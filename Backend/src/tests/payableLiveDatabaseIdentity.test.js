'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    productionDatabaseConfigured,
    verifyPayableLiveDatabaseIdentity
} = require('../config/payableLiveDatabaseIdentity');

const env = {
    NODE_ENV: 'production',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    DB_NAME: 'southwes_prod',
    DB_USER: 'southwes_app'
};

const identity = {
    database_name: 'southwes_prod',
    authenticated_user: 'southwes_app@localhost',
    server_port: 3306,
    isolated: 0
};

test('accepts verified production configuration', () => {
    assert.equal(productionDatabaseConfigured(env), true);
});

test('rejects unsafe database configurations', () => {
    for (const override of [
        { NODE_ENV: 'test' },
        { APP_ENV: 'staging' },
        { DB_NAME: 'southwes_staging' },
        { DB_NAME: 'south_west' },
        { DB_USER: 'southwes_stgapp' },
        { DB_HOST: 'remote.example.com' },
        { DB_PORT: '3307' },
        { PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true' },
        { PAYABLE_TEST_DIRECT_SETTLEMENT: 'true' }
    ]) {
        assert.equal(
            productionDatabaseConfigured({ ...env, ...override }),
            false
        );
    }
});

test('verifies identity using the supplied transaction', async () => {
    const transaction = {};
    const sequelize = {
        async query(sql, options) {
            assert.match(sql, /CURRENT_USER/);
            assert.equal(options.transaction, transaction);
            return [[identity], {}];
        }
    };

    transaction.sequelize = sequelize;
    assert.equal(
        await verifyPayableLiveDatabaseIdentity(
            sequelize, env, transaction
        ),
        true
    );
});

test('rejects incorrect runtime database identities', async () => {
    for (const override of [
        { database_name: 'southwes_staging' },
        { authenticated_user: 'root@localhost' },
        { authenticated_user: 'southwes_app@%' },
        { server_port: 3307 },
        { isolated: 1 },
        { isolated: null },
        { isolated: undefined },
        { isolated: '' },
        { isolated: ' ' },
        { isolated: false },
        { isolated: [] },
        { isolated: '00' },
        { isolated: '0.0' }
    ]) {
        const sequelize = {
            async query() {
                return [[{ ...identity, ...override }], {}];
            }
        };

        await assert.rejects(
            verifyPayableLiveDatabaseIdentity(sequelize, env),
            /LIVE_DATABASE_IDENTITY_MISMATCH/
        );
    }
});

test('rejects unsafe configuration before querying', async () => {
    let calls = 0;

    const sequelize = {
        async query() {
            calls++;
            return [[identity], {}];
        }
    };

    await assert.rejects(
        verifyPayableLiveDatabaseIdentity(
            sequelize,
            { ...env, APP_ENV: 'staging' }
        ),
        /LIVE_DATABASE_CONFIGURATION_MISMATCH/
    );

    assert.equal(calls, 0);
});

test('rejects foreign or finished live transactions before querying', async () => {
    const sequelize = { query: assert.fail };
    for (const transaction of [{}, { sequelize, finished: 'commit' }]) {
        await assert.rejects(verifyPayableLiveDatabaseIdentity(sequelize, env, transaction),
            /LIVE_DATABASE_TRANSACTION_MISMATCH/);
    }
});
