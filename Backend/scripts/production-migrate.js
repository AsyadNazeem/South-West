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
    if (args.length !== 1 || args[0] !== '--inspect') {
        throw new Error('PRODUCTION_INSPECTION_ONLY');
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

    await run(
        db,
        'inspect',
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
