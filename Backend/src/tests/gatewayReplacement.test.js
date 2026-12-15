'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isolatedReplacementEnabled } = require('../services/gatewayReplacement');
const { evaluateContinuation } = require('../services/gatewayContinuation');

test('replacement capability requires an isolated runner and does not activate genuine modes', t => {
    const settings = { NODE_ENV: 'test', APP_ENV: 'test', GATEWAY_DISPOSABLE_TEST_RUNNER: 'true' };
    for (const [key, value] of Object.entries(settings)) {
        const original = process.env[key];
        process.env[key] = value;
        t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    }
    const env = { NODE_ENV: 'test', PAYABLE_ENVIRONMENT: 'sandbox' };
    assert.equal(isolatedReplacementEnabled(env), true);
    for (const overrides of [
        { APP_ENV: 'production' }, { APP_ENV: 'staging' }, { NODE_ENV: 'development' },
        { PAYABLE_ENVIRONMENT: 'live' }, { PAYABLE_SDK_ENABLED: 'true' },
        { PAYABLE_LIVE_ENABLED: 'true' }, { PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true' }
    ]) assert.equal(isolatedReplacementEnabled({ ...env, ...overrides }), false);
    process.env.GATEWAY_DISPOSABLE_TEST_RUNNER = 'false';
    assert.equal(isolatedReplacementEnabled(env), false);
});

test('settled and refunded orders cannot be replaced even with an injected verifier', async () => {
    for (const status of ['paid', 'refunded', 'partially_refunded']) {
        const decision = await evaluateContinuation({ order: { payment_status: status }, verifyReplacement: assert.fail });
        assert.deepEqual(decision, { action: 'none', reason: 'PAYMENT_COMPLETED' });
    }
});

test('an active or unknown earlier outcome never calls the finality verifier', async () => {
    const order = { order_type: 'online', status: 'pending', payment_status: 'unpaid' };
    const payment = { payment_method: 'card', payment_status: 'pending' };
    for (const status of ['created', 'session_requested', 'awaiting_payment', 'unknown']) {
        const result = await evaluateContinuation({ order, payment, attempts: [{ status }], verifyReplacement: assert.fail });
        assert.deepEqual(result, { action: 'none', reason: 'EARLIER_ATTEMPT_UNRESOLVED' });
    }
    assert.deepEqual(await evaluateContinuation({ order, payment, attempts: [{ status: 'cancelled' }],
        outcome: 'terminal_cancellation' }), { action: 'none', reason: 'TERMINAL_RETRY_UNAVAILABLE' });
});
