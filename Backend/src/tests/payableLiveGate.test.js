'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    payableLiveCheckoutEnabled,
    payableLiveSettlementEnabled
} = require('../config/payableLiveGate');

test('live checkout and settlement remain disabled', () => {
    for (const env of [
        {},
        {
            NODE_ENV: 'production',
            PAYABLE_ENABLED: 'true',
            PAYABLE_APPLICATION_ENABLED: 'true',
            PAYABLE_ENVIRONMENT: 'live',
            PAYABLE_LIVE_ENABLED: 'true',
            PAYABLE_TRANSPORT: 'direct_api'
        },
        {
            APP_ENV: 'staging',
            PAYABLE_LIVE_ENABLED: 'true'
        }
    ]) {
        assert.equal(payableLiveCheckoutEnabled(env), false);
        assert.equal(payableLiveSettlementEnabled(env), false);
    }
});

const { liveEnv } = require('./fixtures/payableLiveFixture');
const { payableLiveOutboxEnabled } = require('../config/payableLiveGate');

test('live gates require independent opt-in and validated production config', () => {
    const env = liveEnv();
    assert.equal(payableLiveSettlementEnabled(env), true);
    assert.equal(payableLiveCheckoutEnabled(env), true);
    assert.equal(payableLiveOutboxEnabled(env), true);
    for (const changes of [
        { PAYABLE_LIVE_SETTLEMENT_ENABLED: undefined },
        { PAYABLE_APPLICATION_ENABLED: 'false' },
        { PAYABLE_LIVE_ENABLED: 'false' },
        { PAYABLE_TRANSPORT: 'jsdk' },
        { PAYABLE_ENVIRONMENT: 'sandbox' },
        { PAYABLE_WEBHOOK_URL: 'https://example.invalid/webhook' },
        { DB_NAME: 'southwes_staging' },
        { DB_USER: 'root' },
        { NODE_ENV: 'test' },
        { APP_ENV: 'staging' },
        { SANDBOX_DISABLE_EMAILS: 'true' },
        { PAYABLE_TEST_DIRECT_SETTLEMENT: 'true' },
        { PAYABLE_STAGING_DIRECT_SETTLEMENT_ENABLED: 'true' },
        { GATEWAY_DISPOSABLE_TEST_RUNNER: 'true' }
    ]) {
        assert.equal(payableLiveSettlementEnabled(liveEnv(changes)), false, JSON.stringify(changes));
        assert.equal(payableLiveCheckoutEnabled(liveEnv(changes)), false);
    }
});

test('closing checkout preserves settlement and existing outbox work', () => {
    const env = liveEnv({ PAYABLE_LIVE_CHECKOUT_ENABLED: 'false' });
    assert.equal(payableLiveSettlementEnabled(env), true);
    assert.equal(payableLiveOutboxEnabled(env), true);
    assert.equal(payableLiveCheckoutEnabled(env), false);
});

test('invalid encryption, disabled outbox or missing SMTP credentials block checkout', () => {
    for (const changes of [
        { PAYABLE_SESSION_ENCRYPTION_KEY: 'invalid' },
        { PAYABLE_LIVE_OUTBOX_ENABLED: 'false' },
        { SMTP_PASS_ORDERS: undefined },
        { EMAIL_PROVIDER: 'mailpit' }
    ]) {
        assert.equal(payableLiveSettlementEnabled(liveEnv(changes)), true);
        assert.equal(payableLiveCheckoutEnabled(liveEnv(changes)), false);
    }
});
