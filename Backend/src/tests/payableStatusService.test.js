'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const {
    liveSdkEnv
} = require('./fixtures/payableLiveFixture');

const {
    createPayableStatusService
} = require('../services/payableStatusService');

const {
    encryptIndicator
} = require('../services/gatewaySessionCrypto');

const {
    readGatewayPaymentConfig
} = require('../config/payableConfig');

function fixture() {
    const env = {
        ...liveSdkEnv(),
        PAYABLE_SESSION_ENCRYPTION_KEY: 'ab'.repeat(32)
    };

    const config = readGatewayPaymentConfig(env);

    const attempt = {
        id: 1,
        provider: 'payable',
        environment: 'live',
        provenance: 'live_provider',
        status: 'awaiting_payment',
        currency: 'LKR',
        expected_amount: '2800.00',
        merchant_invoice_ref: 'SW123456789012345678',
        provider_session_uid: 'fixture-session',
        provider_status_indicator: encryptIndicator(
            'fixture-indicator',
            'payable:live:1:fixture-session',
            env
        ),
        provider_order_id: null,
        provider_transaction_id: null
    };

    const data = {
        merchantKey: config.merchantKey,
        payableOrderId: 'fixture-order',
        payableTransactionId: 'fixture-transaction',
        payableAmount: '2800.00',
        payableCurrency: 'LKR',
        invoiceNo: attempt.merchant_invoice_ref,
        statusCode: 1
    };

    function hash(value) {
        return createHash('sha512')
            .update(value)
            .digest('hex')
            .toUpperCase();
    }

    function sign() {
        data.checkValue = hash([
            data.merchantKey,
            data.payableOrderId,
            data.payableTransactionId,
            data.payableAmount,
            data.payableCurrency,
            data.invoiceNo,
            data.statusCode,
            hash(config.merchantToken)
        ].join('|'));
    }

    sign();

    return { env, attempt, data, sign };
}

function serviceFor(f, fetchImpl) {
    return createPayableStatusService({
        env: f.env,
        fetchImpl: fetchImpl || (async () =>
            Response.json({
                status: 200,
                data: f.data
            }))
    });
}

test('accepts genuine signed successful payment', async () => {
    const f = fixture();
    const result = await serviceFor(f).check(f.attempt);

    assert.equal(result.status, 'verified_success');
    assert.equal(result.evidence.statusCode, '1');
});

test('uses correct production endpoint and POST body', async () => {
    const f = fixture();
    let calls = 0;

    const service = serviceFor(f, async (url, options) => {
        calls++;

        assert.equal(
            url,
            'https://ipgpayment.payable.lk/ipg/pro/check-status'
        );

        assert.equal(options.method, 'POST');
        assert.equal(options.redirect, 'error');

        assert.deepEqual(JSON.parse(options.body), {
            uid: 'fixture-session',
            statusIndicator: 'fixture-indicator'
        });

        return Response.json({
            status: 200,
            data: f.data
        });
    });

    await service.check(f.attempt);
    assert.equal(calls, 1);
});

test('rejects invalid signature', async () => {
    const f = fixture();
    f.data.checkValue = 'A'.repeat(128);

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /STATUS_SIGNATURE_INVALID/
    );
});

test('rejects signed incorrect amount', async () => {
    const f = fixture();
    f.data.payableAmount = '1.00';
    f.sign();

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /STATUS_PAYMENT_MISMATCH/
    );
});

test('rejects signed unrelated invoice', async () => {
    const f = fixture();
    f.data.invoiceNo = 'unrelated-invoice';
    f.sign();

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /STATUS_PAYMENT_MISMATCH/
    );
});

test('rejects incorrect merchant key', async () => {
    const f = fixture();
    f.data.merchantKey = 'incorrect-merchant';
    f.sign();

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /STATUS_SIGNATURE_INVALID/
    );
});

test('rejects incorrect currency', async () => {
    const f = fixture();
    f.data.payableCurrency = 'USD';
    f.sign();

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /STATUS_SIGNATURE_INVALID/
    );
});

test('does not confirm unsuccessful payment', async () => {
    const f = fixture();
    f.data.statusCode = 0;
    f.sign();

    const result = await serviceFor(f).check(f.attempt);

    assert.equal(result.status, 'not_confirmed');
    assert.equal(result.evidence, undefined);
});

test('rejects missing signature field', async () => {
    const f = fixture();
    delete f.data.checkValue;

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /STATUS_FIELD_MISSING/
    );
});

test('rejects mismatched transaction reference', async () => {
    const f = fixture();
    f.attempt.provider_transaction_id = 'different-transaction';

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /STATUS_TRANSACTION_MISMATCH/
    );
});

test('rejects mismatched provider order reference', async () => {
    const f = fixture();
    f.attempt.provider_order_id = 'different-order';

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /STATUS_ORDER_MISMATCH/
    );
});

test('rejects sandbox attempt before network request', async () => {
    const f = fixture();
    f.attempt.environment = 'sandbox';

    let calls = 0;

    const service = serviceFor(f, async () => {
        calls++;
        throw new Error('UNEXPECTED_REQUEST');
    });

    await assert.rejects(
        service.check(f.attempt),
        /STATUS_ATTEMPT_INVALID/
    );

    assert.equal(calls, 0);
});

test('rejects invalid encrypted session indicator', async () => {
    const f = fixture();
    f.attempt.provider_status_indicator = 'invalid';

    await assert.rejects(
        serviceFor(f).check(f.attempt),
        /SESSION_INDICATOR_DECRYPTION_FAILED/
    );
});

test('rejects HTTP errors', async () => {
    const f = fixture();

    const service = serviceFor(f, async () =>
        Response.json({}, { status: 503 })
    );

    await assert.rejects(
        service.check(f.attempt),
        /STATUS_HTTP_REJECTED/
    );
});

test('rejects HTML responses', async () => {
    const f = fixture();

    const service = serviceFor(f, async () =>
        new Response('<html>Error</html>', {
            headers: {
                'Content-Type': 'text/html'
            }
        })
    );

    await assert.rejects(
        service.check(f.attempt),
        /STATUS_HTTP_REJECTED/
    );
});

test('rejects oversized provider responses', async () => {
    const f = fixture();

    const service = serviceFor(f, async () =>
        Response.json({
            status: 200,
            padding: 'x'.repeat(70000)
        })
    );

    await assert.rejects(
        service.check(f.attempt),
        /STATUS_RESPONSE_TOO_LARGE/
    );
});
