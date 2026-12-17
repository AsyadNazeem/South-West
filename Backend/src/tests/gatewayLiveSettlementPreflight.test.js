'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGatewaySettlement } = require('../services/gatewaySettlementService');
const { liveEnv, liveSdkEnv, identity } = require('./fixtures/payableLiveFixture');

test('live settlement checks actual database identity before starting mutation', async () => {
    let queries = 0;
    const sequelize = {
        async query(sql) {
            queries++;
            assert.match(sql, /CURRENT_USER/);
            return [[{ ...identity, database_name: 'wrong' }], {}];
        },
        transaction: assert.fail
    };
    const service = createGatewaySettlement({ models: { sequelize }, env: liveEnv() });
    await assert.rejects(service.settle('a'.repeat(64)), /LIVE_DATABASE_IDENTITY_MISMATCH/);
    assert.equal(queries, 1);
});

test('live settlement disabled by configuration before construction', () => {
    assert.throws(() => createGatewaySettlement({
        models: {}, env: liveEnv({ PAYABLE_LIVE_SETTLEMENT_ENABLED: 'false' })
    }), /Sandbox settlement required/);
});

test('Standard live JSDK settlement still checks runtime identity before mutation', async () => {
    let queries = 0;
    const sequelize = {
        async query(sql) {
            queries++;
            assert.match(sql, /CURRENT_USER/);
            return [[{ ...identity, database_name: 'wrong' }], {}];
        },
        transaction: assert.fail
    };
    const service = createGatewaySettlement({ models: { sequelize }, env: liveSdkEnv() });
    await assert.rejects(service.settle('a'.repeat(64)), /LIVE_DATABASE_IDENTITY_MISMATCH/);
    assert.equal(queries, 1);
});
