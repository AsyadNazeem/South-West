'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { verifySandboxDatabaseIdentity } = require('../config/payableSandboxDatabaseIdentity');

const env = {
    NODE_ENV: 'development', PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true', PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true',
    SANDBOX_DISABLE_EMAILS: 'true', DB_HOST: '127.0.0.1', DB_NAME: 'south_west',
    PAYABLE_ENABLED: 'true', PAYABLE_APPLICATION_ENABLED: 'true', PAYABLE_SDK_ENABLED: 'true'
};

function connection(identity = {}) {
    return {
        options: { host: '127.0.0.1', port: 3306, database: 'south_west' },
        async query() { return [{ database_name: 'south_west', server_port: 3306, skip_networking: 0, ...identity }]; }
    };
}

test('sandbox identity requires approved flags and matching live connection identity', async () => {
    assert.equal(await verifySandboxDatabaseIdentity(connection(), env), true);
});

test('rejects nonlocal, wrong port, wrong database, production and live configuration', async () => {
    for (const options of [
        { host: 'db.example.test', port: 3306, database: 'south_west' },
        { host: 'localhost', port: 3307, database: 'south_west' },
        { host: 'localhost', port: 3306, database: 'other' }
    ]) {
        await assert.rejects(verifySandboxDatabaseIdentity({ options, query: async () => [] }, env));
    }
    for (const override of [{ NODE_ENV: 'production' }, { PAYABLE_ENVIRONMENT: 'live' },
        { PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false' }, { SANDBOX_DISABLE_EMAILS: 'false' }]) {
        await assert.rejects(verifySandboxDatabaseIdentity(connection(), { ...env, ...override }));
    }
});

test('rejects actual MySQL identity mismatch', async () => {
    await assert.rejects(verifySandboxDatabaseIdentity(connection({ database_name: 'wrong' }), env));
    await assert.rejects(verifySandboxDatabaseIdentity(connection({ server_port: 3307 }), env));
});
