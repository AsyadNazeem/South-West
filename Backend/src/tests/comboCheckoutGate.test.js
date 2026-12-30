'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

const originalEnv = { ...process.env };

const productionEnv = {
    NODE_ENV: 'production',
    APP_ENV: 'production',
    DB_NAME: 'southwes_prod',
    DB_USER: 'southwes_app',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    COMBO_OFFERS_ENABLED: '1',
    COMBO_EXPECTED_DATABASE: 'southwes_prod',
    COMBO_CARD_ENABLED: '0'
};

function restoreEnv() {
    for (const key of Object.keys(process.env)) {
        delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
}

beforeEach(() => {
    for (const key of Object.keys(process.env)) {
        delete process.env[key];
    }
    Object.assign(process.env, productionEnv);
});

afterEach(restoreEnv);

function fixture(overrides = {}) {
    const database = overrides.database || process.env.DB_NAME;
    const username = overrides.username || process.env.DB_USER;
    const calls = [];

    const sequelize = {
        config: {
            database,
            host: overrides.host || 'localhost'
        },

        getDialect: () => 'mysql',

        async query(sql, options = {}) {
            calls.push({ sql, options });

            if (overrides.queryError) {
                throw new Error('Simulated database failure');
            }

            if (sql.includes('CURRENT_USER()')) {
                return [[{
                    database_name: database,
                    db: database,
                    authenticated_user: username + '@localhost',
                    server_port: 3306,
                    isolated: 0,
                    ...overrides.identity
                }], {}];
            }

            if (sql.includes('information_schema.TABLES')) {
                return [[{
                    count: overrides.schemaCount ?? 4
                }], {}];
            }

            if (sql.includes('SELECT DATABASE()')) {
                return [[{
                    db: overrides.actualDatabase || database
                }], {}];
            }

            assert.fail('Unexpected query: ' + sql);
        }
    };

    const gate = proxyquire('../services/comboCheckoutGate', {
        '../models': {
            sequelize,
            '@noCallThru': true,
            '@runtimeGlobal': true
        },
        './comboInventory': {
            enabled: async () => {
                if (overrides.inventoryError) {
                    throw new Error('Incomplete inventory');
                }
                return overrides.inventoryEnabled !== false;
            },
            '@noCallThru': true,
            '@runtimeGlobal': true
        }
    });

    return { gate, sequelize, calls };
}

async function admission(gate) {
    const req = {};
    let nextCalls = 0;
    let nextError;
    const headers = {};

    const res = {
        set(name, value) {
            headers[name] = value;
        }
    };

    await gate.applicationComboAdmission(req, res, error => {
        nextCalls++;
        nextError = error;
    });

    assert.equal(nextCalls, 1);
    assert.equal(nextError, undefined);

    return {
        combo: gate.comboCheckoutAdmitted(req),
        card: gate.comboCardCheckoutAdmitted(req),
        headers
    };
}

test('activation flag disabled prevents database verification', async () => {
    delete process.env.COMBO_OFFERS_ENABLED;

    const { gate, sequelize, calls } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
    assert.equal(calls.length, 0);
});

test('valid production database enables combos', async () => {
    const { gate, sequelize } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), true);
});

test('production without APP_ENV remains compatible', async () => {
    delete process.env.APP_ENV;

    const { gate, sequelize } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), true);
});

test('missing expected database disables combos', async () => {
    delete process.env.COMBO_EXPECTED_DATABASE;

    const { gate, sequelize } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('incorrect configured database disables combos', async () => {
    const { gate, sequelize } = fixture({
        database: 'south_west'
    });

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('incorrect authenticated database user disables combos', async () => {
    const { gate, sequelize } = fixture({
        identity: { authenticated_user: 'root@localhost' }
    });

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('incorrect actual database disables combos', async () => {
    const { gate, sequelize } = fixture({
        actualDatabase: 'southwes_staging'
    });

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('missing independent inventory disables combos', async () => {
    const { gate, sequelize } = fixture({
        inventoryEnabled: false
    });

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('incomplete inventory schema disables combos', async () => {
    const { gate, sequelize } = fixture({
        inventoryError: true
    });

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('missing direct checkout table disables combos', async () => {
    const { gate, sequelize } = fixture({
        schemaCount: 3
    });

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('database failure does not block ordinary request middleware', async () => {
    const { gate } = fixture({ queryError: true });

    const result = await admission(gate);

    assert.equal(result.combo, false);
    assert.equal(result.card, false);
});

test('valid production admission permits COD without combo card', async () => {
    const { gate } = fixture();

    const result = await admission(gate);

    assert.equal(result.combo, true);
    assert.equal(result.card, false);
    assert.equal(result.headers['Cache-Control'], 'no-store');
});

test('combo card requires explicit independent activation', async () => {
    process.env.COMBO_CARD_ENABLED = '1';

    const { gate } = fixture();

    const result = await admission(gate);

    assert.equal(result.combo, true);
    assert.equal(result.card, true);
});

test('combo card flag cannot bypass failed database verification', async () => {
    process.env.COMBO_CARD_ENABLED = '1';

    const { gate } = fixture({ schemaCount: 3 });

    const result = await admission(gate);

    assert.equal(result.combo, false);
    assert.equal(result.card, false);
});

function stagingEnv() {
    Object.assign(process.env, {
        APP_ENV: 'staging',
        DB_NAME: 'southwes_staging',
        DB_USER: 'southwes_stgapp',
        COMBO_EXPECTED_DATABASE: 'southwes_staging',
        PAYABLE_LIVE_ENABLED: 'false',
        SANDBOX_DISABLE_EMAILS: 'true'
    });
}

test('valid staging identity enables combos', async () => {
    stagingEnv();

    const { gate, sequelize } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), true);
});

test('staging rejects incorrect authenticated user', async () => {
    stagingEnv();

    const { gate, sequelize } = fixture({
        identity: { authenticated_user: 'southwes_app@localhost' }
    });

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('staging rejects enabled live payments', async () => {
    stagingEnv();

    process.env.PAYABLE_LIVE_ENABLED = 'true';

    const { gate, sequelize } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('staging rejects disabled email suppression', async () => {
    stagingEnv();

    process.env.SANDBOX_DISABLE_EMAILS = 'false';

    const { gate, sequelize } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('local development remains enabled with complete schema', async () => {
    Object.assign(process.env, {
        NODE_ENV: 'development',
        COMBO_LOCAL_TEST: '1',
        DB_NAME: 'south_west'
    });

    const { gate, sequelize } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), true);
});

test('local development rejects incomplete schema', async () => {
    Object.assign(process.env, {
        NODE_ENV: 'development',
        COMBO_LOCAL_TEST: '1',
        DB_NAME: 'south_west'
    });

    const { gate, sequelize } = fixture({ schemaCount: 3 });

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('production cannot use local development admission', async () => {
    process.env.COMBO_LOCAL_TEST = '1';
    delete process.env.COMBO_OFFERS_ENABLED;

    const { gate, sequelize } = fixture();

    assert.equal(await gate.applicationComboEnabled(sequelize), false);
});

test('database verification preserves the supplied transaction', async () => {
    const { gate, sequelize, calls } = fixture();

    const transaction = { sequelize };

    assert.equal(
        await gate.applicationComboEnabled(sequelize, transaction),
        true
    );

    assert.ok(calls.length > 0);

    for (const call of calls) {
        assert.equal(call.options.transaction, transaction);
    }
});
