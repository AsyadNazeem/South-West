'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const { createGatewayPaymentEvidence } =
    require('../services/gatewayPaymentEvidenceService');

const env = {
    PAYABLE_ENABLED: 'true',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_BASE_URL:
        'https://sandboxipgpayment.payable.lk',
    PAYABLE_CURRENCY: 'LKR',
    PAYABLE_ORIGIN_DOMAIN: 'https://shop.example',
    PAYABLE_RETURN_URL: 'https://shop.example/return',
    PAYABLE_WEBHOOK_URL: 'https://shop.example/payment',
    PAYABLE_REFUND_WEBHOOK_URL:
        'https://shop.example/refund',
    PAYABLE_MERCHANT_KEY: 'test-merchant',
    PAYABLE_MERCHANT_TOKEN: 'test-token',
    PAYABLE_BUSINESS_KEY: 'test-business',
    PAYABLE_BUSINESS_TOKEN: 'test-business-token'
};

const sha512 = value =>
    createHash('sha512')
        .update(value)
        .digest('hex')
        .toUpperCase();

function notification(changes = {}) {
    const data = {
        merchantKey: 'test-merchant',
        payableOrderId: 'order-1',
        payableTransactionId: 'transaction-1',
        payableAmount: '010.0',
        payableCurrency: 'LKR',
        invoiceNo: 'invoice-1',
        statusCode: '02',
        ...changes
    };

    data.checkValue = sha512([
        data.merchantKey,
        data.payableOrderId,
        data.payableTransactionId,
        data.payableAmount,
        data.payableCurrency,
        data.invoiceNo,
        data.statusCode,
        sha512(env.PAYABLE_MERCHANT_TOKEN)
    ].join('|'));

    return data;
}

function fixture() {
    const calls = [];

    const service = createGatewayPaymentEvidence({
        env,
        sequelize: {
            async query(sql, options) {
                calls.push({
                    sql,
                    ...options.replacements
                });
            }
        }
    });

    return { service, calls };
}

test('disabled gateway rejects ingestion service', () => {
    assert.throws(
        () => createGatewayPaymentEvidence({
            env: {},
            sequelize: {}
        }),
        /disabled/
    );
});

test('valid evidence preserves signed representations', async () => {
    const f = fixture();

    const result = await f.service.ingest(notification());

    assert.equal(result.accepted, true);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].amount, '010.0');
    assert.equal(f.calls[0].statusCode, '02');
    assert.equal(f.calls[0].environment, 'sandbox');
});

test('invalid signatures never reach database', async () => {
    const f = fixture();

    await assert.rejects(
        f.service.ingest({
            ...notification(),
            payableAmount: '100.00'
        }),
        /signature/
    );

    assert.equal(f.calls.length, 0);
});

test('numeric coercion is rejected', async () => {
    const f = fixture();

    await assert.rejects(
        f.service.ingest({
            ...notification(),
            payableAmount: 10
        }),
        /field/
    );

    assert.equal(f.calls.length, 0);
});

test('duplicate notifications use identical digest', async () => {
    const f = fixture();

    const first = await f.service.ingest(notification());
    const second = await f.service.ingest(notification());

    assert.equal(first.digest, second.digest);

    assert.match(
        f.calls[0].sql,
        /ON DUPLICATE KEY UPDATE id = id/
    );
});

test('distinct signed statuses use distinct digests', async () => {
    const f = fixture();

    const first = await f.service.ingest(notification());

    const second = await f.service.ingest(
        notification({ statusCode: '99' })
    );

    assert.notEqual(first.digest, second.digest);
});

test('unsupported identifiers are rejected', async () => {
    const f = fixture();

    await assert.rejects(
        f.service.ingest(
            notification({ invoiceNo: 'invalid reference' })
        ),
        /representation/
    );

    assert.equal(f.calls.length, 0);
});

test('unknown invoices are preserved for reconciliation', async () => {
    const f = fixture();

    await f.service.ingest(
        notification({ invoiceNo: 'unknown-invoice' })
    );

    assert.equal(f.calls[0].invoice, 'unknown-invoice');
});

test('database failure is not reported as acceptance', async () => {
    const service = createGatewayPaymentEvidence({
        env,
        sequelize: {
            async query() {
                throw new Error('Database unavailable');
            }
        }
    });

    await assert.rejects(
        service.ingest(notification()),
        /Database unavailable/
    );
});

test('verified ingestion does not settle payments', async () => {
    const f = fixture();

    await f.service.ingest(notification());

    assert.equal(f.calls.length, 1);
    assert.match(
        f.calls[0].sql,
        /INSERT INTO gateway_payment_evidence/
    );
});
