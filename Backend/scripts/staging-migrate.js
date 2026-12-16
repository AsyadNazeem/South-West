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

const RESERVATION_MIGRATION = '20261212143000-create-order-stock-reservations.js';
const OUTBOX_MIGRATION = '20261215100000-add-gateway-outbox-delivery-metadata.js';
const REFUND_REQUEST_MIGRATION = '20261215110000-create-gateway-refund-requests.js';
const NOTIFICATION_RETRY_MIGRATION = '20261215120000-add-gateway-notification-manual-retry.js';
const DIRECT_PROVENANCE_MIGRATION = '20261215130000-add-payable-direct-attempt-provenance.js';
const SESSION_MIGRATION = '20261216190000-add-payable-session-persistence.js';
const AUTHORIZED = Object.freeze([...EXPECTED, RESERVATION_MIGRATION, OUTBOX_MIGRATION, REFUND_REQUEST_MIGRATION, NOTIFICATION_RETRY_MIGRATION, DIRECT_PROVENANCE_MIGRATION, SESSION_MIGRATION]);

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

    if (pending.some(name => !AUTHORIZED.includes(name))) {
        throw new Error('STAGING_UNEXPECTED_PENDING_MIGRATION');
    }

    if (AUTHORIZED.some(name => !files.includes(name))) {
        throw new Error('STAGING_EXPECTED_MIGRATION_MISSING');
    }

    const baseline = files.filter(name => !AUTHORIZED.includes(name));

    if (baseline.length !== 155) {
        throw new Error('STAGING_BASELINE_COUNT_MISMATCH');
    }

    const completed = AUTHORIZED.filter(name => applied.includes(name));

    if (completed.some((name, index) => name !== AUTHORIZED[index])) {
        throw new Error('STAGING_MIGRATION_ORDER_MISMATCH');
    }

    if (files.filter(name => AUTHORIZED.includes(name)).some((name, index) => name !== AUTHORIZED[index])) {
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
    if (hash.digest('hex') !== '9d2aa7a4b379f29746fa96274a35377d352f28df855ac82be97c9d5ac3fa553d') throw new Error('STAGING_MIGRATION_INTEGRITY_FAILURE');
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

async function verifyReservationTable(db) {
    const tables = await db.query(
        "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_stock_reservations' AND TABLE_TYPE = 'BASE TABLE' AND ENGINE = 'InnoDB'",
        { type: 'SELECT', logging: false }
    );
    if (tables.length !== 1) throw new Error('STAGING_RESERVATION_TABLE_MISMATCH');
}

async function verifyOutboxMetadata(db) {
    const fields = await db.query(`
        SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'gateway_payment_outbox'
          AND COLUMN_NAME IN ('last_attempt_at','failure_category','acceptance_reference')`,
    { type: 'SELECT', logging: false });
    const types = { last_attempt_at: 'datetime', failure_category: 'varchar', acceptance_reference: 'varchar' };
    if (fields.length !== Object.keys(types).length ||
        fields.some(field => field.IS_NULLABLE !== 'YES' || field.DATA_TYPE !== types[field.COLUMN_NAME])) {
        throw new Error('STAGING_OUTBOX_METADATA_MISMATCH');
    }
}

async function verifyRefundRequests(db) {
    const tables = await db.query(
        "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='gateway_refund_requests' AND ENGINE='InnoDB'",
        { type: 'SELECT', logging: false }
    );
    if (tables.length !== 1) throw new Error('STAGING_REFUND_REQUEST_SCHEMA_MISMATCH');
}

async function verifyNotificationRetryColumns(db) {
    const columns = await db.query(`
        SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='gateway_payment_outbox'
          AND COLUMN_NAME IN ('manual_retry_attempt','manual_retry_safe_history')`, {
        type: 'SELECT', logging: false
    });
    const fields = new Map(columns.map(field => [field.COLUMN_NAME, field]));
    if (fields.get('manual_retry_attempt')?.DATA_TYPE !== 'int' ||
        fields.get('manual_retry_attempt')?.IS_NULLABLE !== 'YES' ||
        fields.get('manual_retry_safe_history')?.DATA_TYPE !== 'tinyint' ||
        fields.get('manual_retry_safe_history')?.IS_NULLABLE !== 'NO') {
        throw new Error('STAGING_NOTIFICATION_RETRY_SCHEMA_MISMATCH');
    }
}

async function verifyDirectProvenanceColumn(db, upgraded = true) {
    const [column] = await db.query(`SELECT COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='gateway_payment_attempts' AND COLUMN_NAME='provenance'`,
    { type: 'SELECT', logging: false });
    const prior = "'synthetic_test','payable_sdk_sandbox','legacy_unknown','live_provider'";
    const expected = `enum(${prior}${upgraded ? ",'payable_direct_sandbox'" : ''})`;
    if (column?.COLUMN_TYPE !== expected || column.IS_NULLABLE !== 'NO' ||
        !['legacy_unknown', "'legacy_unknown'"].includes(column.COLUMN_DEFAULT)) {
        throw new Error('STAGING_DIRECT_PROVENANCE_COLUMN_MISMATCH');
    }
}

async function verifySessionSchema(db, expected = true) {
    const columns = await db.query(`
        SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'gateway_payment_attempts'
          AND COLUMN_NAME IN (
              'provider_session_uid',
              'provider_status_indicator'
          )`, { type: 'SELECT', logging: false });

    if (!expected) {
        if (columns.length !== 0) {
            throw new Error('STAGING_SESSION_OBJECTS_ALREADY_EXIST');
        }
        return;
    }

    const fields = new Map(
        columns.map(column => [column.COLUMN_NAME, column])
    );

    if (columns.length !== 2 ||
        fields.get('provider_session_uid')?.COLUMN_TYPE !== 'varchar(150)' ||
        fields.get('provider_session_uid')?.IS_NULLABLE !== 'YES' ||
        fields.get('provider_status_indicator')?.COLUMN_TYPE !== 'text' ||
        fields.get('provider_status_indicator')?.IS_NULLABLE !== 'YES') {
        throw new Error('STAGING_SESSION_SCHEMA_MISMATCH');
    }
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
        if (pending.length === AUTHORIZED.length) {
            const existing = await db.query(
                "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND (LEFT(TABLE_NAME, 8) = 'gateway_' OR TABLE_NAME IN ('staging_gateway_release_started', 'order_stock_reservations', 'staging_reservation_release_started', 'staging_outbox_release_started', 'staging_refund_request_release_started', 'staging_notification_retry_release_started', 'staging_direct_provenance_release_started'))",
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
        if (applied.includes(RESERVATION_MIGRATION)) {
            await verifyReservationTable(db);
        } else {
            const parents = await db.query(
                `SELECT c.TABLE_NAME FROM information_schema.COLUMNS c
                 JOIN information_schema.TABLES t USING (TABLE_SCHEMA, TABLE_NAME)
                 WHERE c.TABLE_SCHEMA = DATABASE() AND c.TABLE_NAME IN ('orders','inventory_stock')
                   AND c.COLUMN_NAME = 'id' AND c.DATA_TYPE = 'bigint'
                   AND c.COLUMN_TYPE LIKE '%unsigned%' AND c.COLUMN_KEY = 'PRI' AND t.ENGINE = 'InnoDB'`,
                { type: 'SELECT', logging: false }
            );
            if (parents.length !== 2) throw new Error('STAGING_RESERVATION_PARENT_SCHEMA_MISMATCH');
        }
        if (pending[0] === RESERVATION_MIGRATION) {
            const existing = await db.query(
                "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('order_stock_reservations', 'staging_reservation_release_started')",
                { type: 'SELECT', logging: false }
            );
            if (existing.length) throw new Error('STAGING_RESERVATION_OBJECTS_ALREADY_EXIST');
        }
        if (applied.includes(OUTBOX_MIGRATION)) await verifyOutboxMetadata(db);
        if (applied.includes(REFUND_REQUEST_MIGRATION)) await verifyRefundRequests(db);
        if (applied.includes(NOTIFICATION_RETRY_MIGRATION)) await verifyNotificationRetryColumns(db);
        if (applied.includes(DIRECT_PROVENANCE_MIGRATION)) await verifyDirectProvenanceColumn(db);
        if (pending[0] === DIRECT_PROVENANCE_MIGRATION) {
            const markers = await db.query(`SELECT TABLE_NAME FROM information_schema.TABLES
                WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='staging_direct_provenance_release_started'`,
            { type: 'SELECT', logging: false });
            if (markers.length) throw new Error('STAGING_DIRECT_PROVENANCE_RELEASE_INTERRUPTED');
            await verifyDirectProvenanceColumn(db, false);
        }
        if (applied.includes(SESSION_MIGRATION)) {
            await verifySessionSchema(db);
        } else if (applied.includes(DIRECT_PROVENANCE_MIGRATION)) {
            const markers = await db.query(
                `SELECT TABLE_NAME FROM information_schema.TABLES
                 WHERE TABLE_SCHEMA=DATABASE()
                   AND TABLE_NAME='staging_session_release_started'`,
                { type: 'SELECT', logging: false }
            );

            if (markers.length) {
                throw new Error('STAGING_SESSION_RELEASE_INTERRUPTED');
            }

            await verifySessionSchema(db, false);
        }

        if (mode === 'inspect') {
            console.log('Inspection complete. No migrations executed.');
            return;
        }
        if (mode !== 'apply') throw new Error('STAGING_INVALID_MIGRATION_COMMAND');
        if (pending.length === 0) return;
        const reservationRelease = pending[0] === RESERVATION_MIGRATION;
        const outboxRelease = pending[0] === OUTBOX_MIGRATION;
        const refundRelease = pending[0] === REFUND_REQUEST_MIGRATION;
        const retryRelease = pending[0] === NOTIFICATION_RETRY_MIGRATION;
        const directOnly = pending[0] === DIRECT_PROVENANCE_MIGRATION;
        const sessionOnly = pending.length === 1 &&
            pending[0] === SESSION_MIGRATION;
        if (!reservationRelease && !outboxRelease && !refundRelease && !retryRelease && !directOnly && !sessionOnly && pending.length !== AUTHORIZED.length) {
            throw new Error('STAGING_REQUIRES_CLEAN_MIGRATION_BASELINE');
        }

        // Atomic one-use marker survives process failure and blocks competing runners.
        const marker = sessionOnly ? 'staging_session_release_started'
            : directOnly ? 'staging_direct_provenance_release_started'
            : retryRelease ? 'staging_notification_retry_release_started'
            : refundRelease ? 'staging_refund_request_release_started'
            : outboxRelease ? 'staging_outbox_release_started'
            : reservationRelease ? 'staging_reservation_release_started' : 'staging_gateway_release_started';
        await db.query('CREATE TABLE ' + marker + ' (id INT PRIMARY KEY) ENGINE=InnoDB');
        const queryInterface = db.getQueryInterface();

        for (const name of pending) {
            await verifyStagingDatabaseIdentity(db);

            const migration = require(path.join(directory, name));

            if (typeof migration.up !== 'function') {
                throw new Error('STAGING_INVALID_MIGRATION');
            }

            console.log('Applying:', name);

            if (name === DIRECT_PROVENANCE_MIGRATION) await verifyDirectProvenanceColumn(db, false);
            if (name === SESSION_MIGRATION) {
                await verifySessionSchema(db, false);
            }

            await migration.up(queryInterface, Sequelize);

            if (name === SESSION_MIGRATION) {
                await verifySessionSchema(db);
            }
            if (name === DIRECT_PROVENANCE_MIGRATION) await verifyDirectProvenanceColumn(db);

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
        await verifyReservationTable(db);
        await verifyOutboxMetadata(db);
        await verifyRefundRequests(db);
        await verifyNotificationRetryColumns(db);
        await verifyDirectProvenanceColumn(db);
        await verifySessionSchema(db);
        console.log('Staging migrations completed.');
    } finally {
        await db.close();
    }
}

module.exports = { EXPECTED, AUTHORIZED, RESERVATION_MIGRATION, OUTBOX_MIGRATION, REFUND_REQUEST_MIGRATION, NOTIFICATION_RETRY_MIGRATION, DIRECT_PROVENANCE_MIGRATION, SESSION_MIGRATION, validateLedger, parseMode, migrationFiles, run, main };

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
