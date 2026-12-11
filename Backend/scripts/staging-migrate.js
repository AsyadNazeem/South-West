'use strict';

const fs = require('node:fs');
const path = require('node:path');

const EXPECTED = Object.freeze([
    '20261210180000-create-gateway-lifecycle.js',
    '20261210190000-create-gateway-payment-evidence.js',
    '20261210200000-create-gateway-refund-evidence.js',
    '20261210210000-create-gateway-recovery-tokens.js',
    '20261210220000-create-gateway-reconciliation.js',
    '20261211010000-create-gateway-invoice-records.js',
    '20261211120000-add-gateway-attempt-provenance.js',
    '20261211130000-create-gateway-recovery-audit.js'
]);

function validateLedger(files, applied) {
    if (new Set(files).size !== files.length ||
        new Set(applied).size !== applied.length) {
        throw new Error('STAGING_DUPLICATE_MIGRATION');
    }

    const unknown = applied.filter(name => !files.includes(name));

    if (unknown.length) {
        throw new Error('STAGING_UNKNOWN_APPLIED_MIGRATION');
    }

    const pending = files.filter(name => !applied.includes(name));

    if (pending.some(name => !EXPECTED.includes(name))) {
        throw new Error('STAGING_UNEXPECTED_PENDING_MIGRATION');
    }

    if (EXPECTED.some(name => !files.includes(name))) {
        throw new Error('STAGING_EXPECTED_MIGRATION_MISSING');
    }

    const baseline = files.filter(name => !EXPECTED.includes(name));

    if (baseline.length !== 155) {
        throw new Error('STAGING_BASELINE_COUNT_MISMATCH');
    }

    const completed = EXPECTED.filter(name => applied.includes(name));

    if (completed.some((name, index) => name !== EXPECTED[index])) {
        throw new Error('STAGING_MIGRATION_ORDER_MISMATCH');
    }

    if (files.filter(name => EXPECTED.includes(name)).some((name, index) => name !== EXPECTED[index])) {
        throw new Error('STAGING_MIGRATION_ORDER_MISMATCH');
    }
    return pending.sort();
}

function parseMode(args) {

    const inspect = args.length === 0 ||
        (args.length === 1 && args[0] === '--inspect');

    const apply = args.length === 1 &&
        args[0] === '--apply-staging';

    if (!inspect && !apply) {
        throw new Error('STAGING_INVALID_MIGRATION_COMMAND');
    }

    return apply ? 'apply' : 'inspect';
}

function migrationFiles(directory) {
    const hash = require('node:crypto').createHash('sha256');
    const files = fs.readdirSync(directory).filter(name => name.endsWith('.js')).sort();
    for (const name of files) {
        const file = path.join(directory, name);
        if (!fs.lstatSync(file).isFile() || fs.realpathSync(file) !== file) {
            throw new Error('STAGING_MIGRATION_FILE_NOT_AUTHORIZED');
        }
        hash.update(name).update('\0').update(fs.readFileSync(file)).update('\0');
    }
    if (hash.digest('hex') !== '9def3348606fc1615d4274a217283308d68e0e1140f73c5744ebc9d0e4b2981e') throw new Error('STAGING_MIGRATION_INTEGRITY_FAILURE');
    return files;
}

async function main(args = process.argv.slice(2)) {
    const mode = parseMode(args);
    const {
        STAGING_IDENTITY,
        assertStagingRuntimeConfiguration,
        assertStagingAuthenticationSecrets
    } = require('../src/config/stagingEnvironment');

    const root = path.resolve(__dirname, '..');

    if (root !== STAGING_IDENTITY.backendRoot ||
        fs.realpathSync(root) !== STAGING_IDENTITY.backendRoot) {
        throw new Error('STAGING_MIGRATION_ROOT_NOT_AUTHORIZED');
    }

    require('dotenv').config({
        path: path.join(root, '.env')
    });

    assertStagingRuntimeConfiguration();
    assertStagingAuthenticationSecrets();

    const {
        verifyStagingDatabaseIdentity
    } = require('../src/config/stagingDatabaseIdentity');

    const { Sequelize } = require('sequelize');

    const config = require(
        '../src/config/sequelize-config'
    ).production;

    const db = new Sequelize({
        ...config,
        logging: false,
        pool: { max: 1, min: 0 }
    });

    return run(db, mode, path.join(root, 'src/migrations'), verifyStagingDatabaseIdentity, Sequelize);
}

async function run(db, mode, directory, verifyStagingDatabaseIdentity, Sequelize) {
    try {
        await verifyStagingDatabaseIdentity(db);

        console.log('Staging database identity verified.');

        const files = migrationFiles(directory);

        const rows = await db.query(
            'SELECT name FROM SequelizeMeta ORDER BY name',
            { type: 'SELECT', logging: false }
        );

        const applied = rows.map(row => row.name);
        const pending = validateLedger(files, applied);

        console.log('Local migrations:', files.length);
        console.log('Applied migrations:', applied.length);
        console.log('Pending migrations:', pending.length);

        for (const name of pending) {
            console.log('Pending:', name);
        }

        // Pre-existing objects can be left by an earlier runner before a ledger insert.
        if (pending.length === EXPECTED.length) {
            const existing = await db.query(
                "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND (LEFT(TABLE_NAME, 8) = 'gateway_' OR TABLE_NAME = 'staging_gateway_release_started')",
                { type: 'SELECT', logging: false }
            );
            if (existing.length) throw new Error('STAGING_GATEWAY_OBJECTS_ALREADY_EXIST');
            const parents = await db.query(
                `SELECT c.TABLE_NAME FROM information_schema.COLUMNS c
                 JOIN information_schema.TABLES t USING (TABLE_SCHEMA, TABLE_NAME)
                 WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN ('orders','payments','invoices')
                   AND c.COLUMN_NAME = 'id' AND c.DATA_TYPE = 'bigint'
                   AND c.COLUMN_TYPE LIKE '%unsigned%' AND c.COLUMN_KEY = 'PRI' AND t.ENGINE = 'InnoDB'`,
                { type: 'SELECT', logging: false }
            );
            if (parents.length !== 3) throw new Error('STAGING_MIGRATION_PARENT_SCHEMA_MISMATCH');
        }
        if (mode === 'inspect') {
            console.log('Inspection complete. No migrations executed.');
            return;
        }
        if (mode !== 'apply') throw new Error('STAGING_INVALID_MIGRATION_COMMAND');
        if (pending.length !== EXPECTED.length) throw new Error('STAGING_REQUIRES_CLEAN_MIGRATION_BASELINE');

        // Atomic one-use marker survives process failure and blocks competing runners.
        await db.query('CREATE TABLE staging_gateway_release_started (id INT PRIMARY KEY) ENGINE=InnoDB');
        const queryInterface = db.getQueryInterface();

        for (const name of pending) {
            await verifyStagingDatabaseIdentity(db);

            const migration = require(path.join(directory, name));

            if (typeof migration.up !== 'function') {
                throw new Error('STAGING_INVALID_MIGRATION');
            }

            console.log('Applying:', name);

            await migration.up(queryInterface, Sequelize);

            await db.query(
                'INSERT INTO SequelizeMeta (name) VALUES (?)',
                {
                    replacements: [name],
                    logging: false
                }
            );

            console.log('Applied:', name);
        }

        const finalLedger = await db.query('SELECT name FROM SequelizeMeta ORDER BY name', { type: 'SELECT', logging: false });
        if (validateLedger(files, finalLedger.map(row => row.name)).length) {
            throw new Error('STAGING_MIGRATION_LEDGER_INCOMPLETE');
        }
        console.log('Staging migrations completed.');
    } finally {
        await db.close();
    }
}

module.exports = { EXPECTED, validateLedger, parseMode, migrationFiles, run, main };

if (require.main === module) {
    main().catch(error => {
        console.error(
            /^STAGING_[A-Z0-9_]+$/.test(error.message)
                ? error.message
                : 'STAGING_MIGRATION_FAILED'
        );

        process.exitCode = 1;
    });
}
