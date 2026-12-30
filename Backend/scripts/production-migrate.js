'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {
    run
} = require('./staging-migrate');

const {
    productionDatabaseConfigured,
    verifyPayableLiveDatabaseIdentity
} = require('../src/config/payableLiveDatabaseIdentity');

async function main(args = process.argv.slice(2)) {
    const inspect = args.length === 1 &&
        args[0] === '--inspect';

    const apply = args.length === 1 &&
        args[0] === '--apply-production';

    if (!inspect && !apply) {
        throw new Error('PRODUCTION_INVALID_COMMAND');
    }

    if (apply) {
        if (process.env.CONFIRM_PRODUCTION_MIGRATION !==
            'APPLY_SESSION_PRODUCTION_MIGRATION') {
            throw new Error('PRODUCTION_MAINTENANCE_ACCEPTANCE_REQUIRED');
        }

        const maintenance = '/home/southwes/southwest-live-maintenance-AgVLKTJx';
        const { execFileSync } = require('node:child_process');

        execFileSync('sha256sum', ['-c', 'SHA256SUMS'], {
            cwd: maintenance,
            stdio: 'inherit'
        });

        const state = JSON.parse(execFileSync(
            'cloudlinux-selector',
            ['get', '--json', '--interpreter', 'nodejs',
             '--user', 'southwes'],
            { encoding: 'utf8' }
        ));

        const apps = Object.values(state.available_versions)
            .map(v => v.users?.southwes?.applications?.['southwest-backend'])
            .filter(Boolean);

        if (apps.length !== 1 ||
            apps[0].domain !== 'api.southwest.lk' ||
            apps[0].app_status !== 'stopped') {
            throw new Error('PRODUCTION_APPLICATION_NOT_STOPPED');
        }
    }

    const root = path.resolve(__dirname, '..');
    const expectedRoot = '/home/southwes/southwest-backend';

    if (root !== expectedRoot ||
        fs.realpathSync(root) !== expectedRoot) {
        throw new Error('PRODUCTION_ROOT_NOT_AUTHORIZED');
    }

    require('dotenv').config({
        path: path.join(root, '.env'),
        quiet: true
    });

    if (!productionDatabaseConfigured(process.env)) {
        throw new Error('PRODUCTION_DATABASE_NOT_AUTHORIZED');
    }

    for (const name of [
        'PAYABLE_ENABLED',
        'PAYABLE_LIVE_ENABLED',
        'PAYABLE_APPLICATION_ENABLED',
        'PAYABLE_ADMIN_ENABLED',
        'PAYABLE_SANDBOX_SETTLEMENT_ENABLED',
        'PAYABLE_TEST_ACTUAL_SETTLEMENT',
        'PAYABLE_TEST_DIRECT_SETTLEMENT'
    ]) {
        if (process.env[name] &&
            process.env[name] !== 'false') {
            throw new Error('PRODUCTION_PAYMENT_FLAGS_NOT_DISABLED');
        }
    }

    const { Sequelize } = require('sequelize');

    const config = require(
        '../src/config/sequelize-config'
    ).production;

    const db = new Sequelize({
        ...config,
        logging: false,
        pool: { max: 1, min: 0 }
    });

    if (apply) {
        try {
            await verifyPayableLiveDatabaseIdentity(db, process.env);

            const rows = await db.query(
                'SELECT name FROM SequelizeMeta ORDER BY name',
                { type: 'SELECT' }
            );

            const baseline = fs.readFileSync(
                '/home/southwes/southwest-live-maintenance-AgVLKTJx/migrations.before.tsv',
                'utf8'
            ).trim().split(/\r?\n/);

            if (rows.length !== 168 ||
                JSON.stringify(rows.map(r => r.name)) !==
                JSON.stringify(baseline)) {
                throw new Error('PRODUCTION_MIGRATION_BASELINE_CHANGED');
            }

            const active = await db.query(
                `SELECT COUNT(*) AS total
                 FROM information_schema.PROCESSLIST
                 WHERE ID <> CONNECTION_ID()
                 AND (DB='southwes_prod' OR USER='southwes_app')`,
                { type: 'SELECT' }
            );

            if (Number(active[0].total) !== 0) {
                throw new Error('PRODUCTION_DATABASE_CONNECTIONS_ACTIVE');
            }
        } catch (error) {
            await db.close();
            throw error;
        }
    }

    await run(
        db,
        apply ? 'apply' : 'inspect',
        path.join(root, 'src/migrations'),
        connection => verifyPayableLiveDatabaseIdentity(
            connection, process.env),
        Sequelize
    );
}

module.exports = { main };

if (require.main === module) {
    main().catch(error => {
        console.error(
            /^(PRODUCTION|STAGING)_[A-Z0-9_]+$/.test(error.message)
                ? error.message
                : 'PRODUCTION_MIGRATION_INSPECTION_FAILED'
        );

        process.exitCode = 1;
    });
}
