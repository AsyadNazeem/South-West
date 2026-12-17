'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { liveSdkEnv } = require('./fixtures/payableLiveFixture');
const { encryptIndicator } = require('../services/gatewaySessionCrypto');
const { existingSessionPage } = require('../services/gatewayLiveSessionResume');

const now = Date.parse('2026-12-17T08:00:00.000Z');
function fixture() {
    const env = liveSdkEnv({
        PAYABLE_LIVE_SESSION_RESUME_ENABLED: 'true',
        PAYABLE_LIVE_SESSION_RESUME_MAX_MINUTES: '20',
        PAYABLE_LIVE_SESSION_RESUME_FROM: '2026-12-17T07:00:00.000Z'
    });
    return {
        env, now,
        outcome: { gatewayStatus: 'awaiting_payment', reconciliationRequired: false },
        order: {
            id: 12, customer_id: 4, order_type: 'online', status: 'pending',
            payment_status: 'unpaid', total_amount: '2400.00'
        },
        payment: {
            id: 8, order_id: 12, payment_method: 'card', payment_status: 'pending', amount: '2400.00'
        },
        attempt: {
            id: 1, payment_id: 8, order_id: 12, provider: 'payable', environment: 'live',
            provenance: 'live_provider', status: 'awaiting_payment', expected_amount: '2400.00',
            currency: 'LKR', created_at: new Date(now - 60000), provider_session_uid: 'original-uid',
            provider_status_indicator: encryptIndicator('private-indicator', 'payable:live:1:original-uid', env)
        }
    };
}

test('existing live JSDK UID is reconstructed without another dispatch or indicator disclosure', () => {
    const f = fixture();
    const expected = 'https://ipgpayment.payable.lk/ipg/pro?uid=original-uid';
    assert.equal(existingSessionPage(f), expected);
    f.outcome.gatewayStatus = 'provider_attempt_failed';
    assert.equal(existingSessionPage(f), expected);
});

test('existing session resume is opt in, checkout gated and bounded by provider policy', () => {
    for (const changes of [
        { PAYABLE_LIVE_SESSION_RESUME_ENABLED: undefined },
        { PAYABLE_LIVE_SESSION_RESUME_ENABLED: 'false' },
        { PAYABLE_LIVE_CHECKOUT_ENABLED: 'false' },
        { PAYABLE_LIVE_JSDK_ENABLED: 'false' },
        { PAYABLE_LIVE_SESSION_RESUME_MAX_MINUTES: undefined },
        { PAYABLE_LIVE_SESSION_RESUME_MAX_MINUTES: '0' },
        { PAYABLE_LIVE_SESSION_RESUME_MAX_MINUTES: 'bad' },
        { PAYABLE_LIVE_SESSION_RESUME_FROM: undefined },
        { PAYABLE_LIVE_SESSION_RESUME_FROM: '2026-12-17T07:59:30.000Z' }
    ]) {
        const f = fixture();
        Object.assign(f.env, changes);
        assert.equal(existingSessionPage(f), null);
    }
    const f = fixture();
    f.now += 20 * 60000;
    assert.equal(existingSessionPage(f), null);
});

test('resume rejects paid, ambiguous, conflicting, foreign and expired attempts', () => {
    for (const [key, changes] of [
        ['outcome', { gatewayStatus: 'pending_verification' }],
        ['outcome', { reconciliationRequired: true }],
        ['outcome', { gatewayStatus: 'needs_reconciliation' }],
        ['order', { payment_status: 'paid' }],
        ['order', { status: 'cancelled' }],
        ['order', { customer_id: null }],
        ['order', { total_amount: '2401.00' }],
        ['payment', { transaction_reference: 'ref' }],
        ['payment', { payment_status: 'paid' }],
        ['payment', { payment_status: 'failed' }],
        ['payment', { order_id: 99 }],
        ['attempt', { status: 'unknown' }],
        ['attempt', { status: 'confirmed' }],
        ['attempt', { status: 'failed' }],
        ['attempt', { provider_transaction_id: 'tx' }],
        ['attempt', { environment: 'sandbox' }],
        ['attempt', { provenance: 'synthetic_test' }],
        ['attempt', { expected_amount: '1.00' }],
        ['attempt', { order_id: 99 }],
        ['attempt', { payment_id: 99 }],
        ['attempt', { id: 99 }],
        ['attempt', { provider_session_uid: 'different-uid' }],
        ['attempt', { provider_session_uid: 'https://evil.invalid' }],
        ['attempt', { provider_status_indicator: 'corrupt' }],
        ['attempt', { session_expires_at: new Date(now - 1) }]
    ]) {
        const f = fixture();
        Object.assign(f[key], changes);
        assert.equal(existingSessionPage(f), null, key + ': ' + JSON.stringify(changes));
    }
});
