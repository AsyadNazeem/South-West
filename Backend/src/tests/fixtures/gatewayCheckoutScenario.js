'use strict';

const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { assertDisposableDatabase } = require('../../services/gatewaySettlementService');
const { requiresStagingProtection } = require('../../config/stagingEnvironment');

const env = Object.freeze({
    ...require('./localPayableSandbox'),
    NODE_ENV: 'test',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_ENABLED: 'true',
    PAYABLE_APPLICATION_ENABLED: 'true',
    PAYABLE_SDK_ENABLED: 'false',
    PAYABLE_REFUND_WEBHOOK_URL: '',
    PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false'
});

const sha = value => createHash('sha512').update(value).digest('hex').toUpperCase();

function finalityVerifier(outcome, expectedDigest) {
    if (!['failure', 'cancelled'].includes(outcome)) throw new Error('Invalid fixture finality');
    return async digest => digest === expectedDigest
        ? { digest, outcome: outcome === 'cancelled' ? 'irreversible_cancellation' : 'irreversible_failure',
            reference: 'fixture-' + outcome }
        : null;
}

async function createScenario(sequelize, runner = process.env) {
    if (runner.GATEWAY_DISPOSABLE_TEST_RUNNER !== 'true' || runner.NODE_ENV !== 'test' ||
        runner.APP_ENV && runner.APP_ENV !== 'test' || requiresStagingProtection(runner) ||
        !/^pg6_test_[a-f0-9]+$/.test(runner.PG6_TEST_DATABASE || '') ||
        sequelize.options?.database !== runner.PG6_TEST_DATABASE ||
        sequelize.options?.dialectOptions?.socketPath !== runner.PG6_TEST_SOCKET ||
        ['PAYABLE_MERCHANT_KEY', 'PAYABLE_MERCHANT_TOKEN', 'PAYABLE_BUSINESS_KEY',
            'PAYABLE_BUSINESS_TOKEN'].some(key => runner[key])) {
        throw new Error('Isolated gateway fixture authorization required');
    }
    await assertDisposableDatabase(sequelize);

    let outcome = 'pending';
    let dispatches = 0;
    const frames = new Map();

    async function transport(url, { signal, method, headers, body, redirect }) {
        await assertDisposableDatabase(sequelize);
        assert.equal(method, 'POST');
        assert.equal(redirect, 'error');
        assert.equal(headers['Content-Type'], 'application/json');
        const request = JSON.parse(body);
        if (url === env.PAYABLE_BASE_URL + '/ipg/auth/direct-api') {
            assert.equal(headers.Authorization,
                Buffer.from(env.PAYABLE_BUSINESS_KEY + ':' + env.PAYABLE_BUSINESS_TOKEN).toString('base64'));
            assert.deepEqual(request, { grant_type: 'client_credentials', originDomain: env.PAYABLE_ORIGIN_DOMAIN });
            return Response.json({ tokenType: 'Bearer', accessToken: 'fixture-access', expiresIn: '300', environment: 'sandbox' });
        }
        assert.equal(headers.Authorization, 'Bearer fixture-access');
        assert.equal(request.merchantKey, env.PAYABLE_MERCHANT_KEY);
        assert.equal(request.originDomain, env.PAYABLE_ORIGIN_DOMAIN);
        assert.equal(request.returnUrl, env.PAYABLE_RETURN_URL);
        assert.equal(request.webhookUrl, env.PAYABLE_WEBHOOK_URL);
        assert.equal(request.paymentType, 1);
        assert.equal(request.billingAddressCountry, 'LK');
        assert.equal(request.currencyCode, 'LKR');
        assert.match(request.amount, /^\d+\.\d{2}$/);
        assert.equal(request.checkValue, sha([request.merchantKey, request.invoiceId, request.amount,
            request.currencyCode, sha(env.PAYABLE_MERCHANT_TOKEN)].join('|')));
        for (const field of ['merchantToken', 'businessKey', 'businessToken', 'integrationType']) {
            assert.equal(Object.hasOwn(request, field), false);
        }
        if (url !== env.PAYABLE_BASE_URL + '/ipg/sandbox/direct-api') {
            throw new Error('Unexpected fixture transport destination');
        }
        dispatches++;
        if (outcome === 'timeout') {
            await new Promise((resolve, reject) => {
                if (signal.aborted) reject(signal.reason);
                else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
        }
        if (outcome === 'unknown') return Response.json({});
        const uid = 'fixture-' + dispatches;
        return Response.json({
            status: 'PENDING', uid, statusIndicator: 'fixture',
            paymentPage: env.PAYABLE_BASE_URL + '/ipg/sandbox/?uid=' + uid
        });
    }

    function notification(attempt, scenario = 'success') {
        if (attempt.provenance !== 'synthetic_test') throw new Error('Synthetic attempt required');
        const key = String(attempt.id);
        const nominal = frames.get(key) || {
            merchantKey: env.PAYABLE_MERCHANT_KEY,
            payableOrderId: 'fixture-order-' + key,
            payableTransactionId: 'fixture-transaction-' + key,
            payableAmount: String(attempt.expected_amount),
            payableCurrency: 'LKR',
            invoiceNo: attempt.merchant_invoice_ref,
            statusCode: 1
        };
        frames.set(key, nominal);
        const fields = { ...nominal };
        switch (scenario) {
        case 'failure': case 'cancelled': fields.statusCode = 2; break;
        case 'pending': fields.statusCode = 0; break;
        case 'amount-mismatch': fields.payableAmount = '0.01'; break;
        case 'conflict': fields.payableTransactionId += '-conflict'; break;
        case 'reference-mismatch': fields.invoiceNo += '-unknown'; break;
        case 'success': case 'duplicate': case 'concurrent': case 'delayed': case 'invalid-signature': break;
        default: throw new Error('Unknown fixture notification scenario');
        }
        const checkValue = sha([...Object.values(fields), sha(env.PAYABLE_MERCHANT_TOKEN)].join('|'));
        return { ...fields, checkValue: scenario === 'invalid-signature' ? '0'.repeat(128) : checkValue };
    }

    return {
        transport,
        notification,
        setOutcome(value) { outcome = value; },
        get dispatches() { return dispatches; }
    };
}

module.exports = { createScenario, env, finalityVerifier };
