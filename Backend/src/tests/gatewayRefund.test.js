'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const { createGatewayRefund } =
    require('../services/gatewayRefundService');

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
        orderId: 'provider-order-1',
        refundTransactionId: 'refund-tx-1',
        ...changes
    };

    data.checkValue = sha512([
        data.orderId,
        data.refundTransactionId,
        sha512(env.PAYABLE_BUSINESS_TOKEN)
    ].join('|'));

    return data;
}

function fixture(options = {}) {
    const order = {
        id: '1',
        order_type: 'online',
        payment_status: 'paid',
        total_amount: '100.00',
        ...options.order
    };

    const payment = {
        id: '2',
        order_id: '1',
        payment_method: 'card',
        payment_status: 'paid',
        amount: '100.00',
        transaction_reference: 'payment-tx-1',
        ...options.payment
    };

    const attempt = {
        id: '3',
        order_id: '1',
        payment_id: '2',
        provider: 'payable',
        environment: 'sandbox',
        provider_order_id: 'provider-order-1',
        provider_transaction_id: 'payment-tx-1',
        currency: 'LKR',
        expected_amount: '100.00',
        status: 'confirmed',
        ...options.attempt
    };

    const refunds = [...(options.refunds || [])];
    const calls = [];

    let queue = Promise.resolve();

    const models = {
        sequelize: {
            transaction(fn) {
                const result = queue.then(() =>
                    fn({ LOCK: { UPDATE: 'UPDATE' } })
                );

                queue = result.catch(() => {});

                return result;
            },

            async query(sql, opts) {
                calls.push({
                    sql,
                    ...opts.replacements
                });
            }
        },

        Order: {
            async findByPk() {
                return order;
            }
        },

        Payment: {
            async findAll() {
                return [payment];
            }
        },

        GatewayPaymentAttempt: {
            async findOne() {
                return attempt;
            },
            async findAll() {
                return [attempt];
            }
        },

        GatewayRefund: {
            async findAll() {
                return refunds;
            },

            async create(values) {
                const row = {
                    id: String(refunds.length + 1),
                    ...values
                };

                refunds.push(row);

                return row;
            }
        }
    };

    return {
        service: createGatewayRefund({ models, env }),
        refunds,
        calls,
        payment,
        order
    };
}

const request = (refundRef, amount) => ({
    attemptId: '3',
    refundRef,
    amount
});

test('disabled refund service fails closed', () => {
    assert.throws(
        () => createGatewayRefund({
            models: {},
            env: {}
        }),
        /Sandbox refund service required/
    );
});

test('full refund reserves exact original amount', async () => {
    const f = fixture();

    const result = await f.service.reserve(
        request('refund-1', '100.00')
    );

    assert.equal(result.amount, '100.00');
    assert.equal(result.status, 'pending');
    assert.equal(result.dispatchEnabled, false);
    assert.equal(f.refunds.length, 1);
    assert.equal(f.payment.payment_status, 'paid');
});

test('partial refunds respect available balance', async () => {
    const f = fixture();

    await f.service.reserve(request('r1', '40.00'));
    await f.service.reserve(request('r2', '60.00'));

    await assert.rejects(
        f.service.reserve(request('r3', '0.01')),
        /available balance/
    );

    assert.equal(f.refunds.length, 2);
});

test('same refund reference is idempotent', async () => {
    const f = fixture();

    const first = await f.service.reserve(
        request('r1', '10.00')
    );

    const second = await f.service.reserve(
        request('r1', '10.0')
    );

    assert.equal(first.refundId, second.refundId);
    assert.equal(second.alreadyReserved, true);
    assert.equal(f.refunds.length, 1);
});

test('same reference with changed amount is rejected', async () => {
    const f = fixture();

    await f.service.reserve(request('r1', '10.00'));

    await assert.rejects(
        f.service.reserve(request('r1', '20.00')),
        /Conflicting refund reference/
    );
});

test('concurrent reservations cannot exceed original payment', async () => {
    const f = fixture();

    const results = await Promise.allSettled([
        f.service.reserve(request('r1', '60.00')),
        f.service.reserve(request('r2', '60.00'))
    ]);

    assert.equal(
        results.filter(r => r.status === 'fulfilled').length,
        1
    );

    assert.equal(f.refunds.length, 1);
});

test('unknown refunds retain reserved balance', async () => {
    const f = fixture({
        refunds: [{
            id: '1',
            refund_ref: 'unknown-1',
            amount: '80.00',
            status: 'unknown'
        }]
    });

    await assert.rejects(
        f.service.reserve(request('r2', '20.01')),
        /available balance/
    );
});

test('unconfirmed payment cannot be refunded', async () => {
    const f = fixture({
        attempt: { status: 'awaiting_payment' }
    });

    await assert.rejects(
        f.service.reserve(request('r1', '10.00')),
        /Ineligible refund payment/
    );
});

test('COD payment cannot use gateway refunds', async () => {
    const f = fixture({
        payment: { payment_method: 'cash' }
    });

    await assert.rejects(
        f.service.reserve(request('r1', '10.00')),
        /Ineligible refund payment/
    );
});

test('payment reference mismatch prevents refund', async () => {
    const f = fixture({
        payment: { transaction_reference: 'different' }
    });

    await assert.rejects(
        f.service.reserve(request('r1', '10.00')),
        /financial mismatch/
    );
});

test('completed refund requires synchronized payment status', async () => {
    const f = fixture({
        refunds: [{
            id: '1',
            refund_ref: 'completed-1',
            amount: '20.00',
            status: 'completed'
        }]
    });

    await assert.rejects(
        f.service.reserve(request('r2', '10.00')),
        /status requires reconciliation/
    );
});

test('synchronized partial refund permits remaining balance', async () => {
    const f = fixture({
        payment: {
            payment_status: 'partially_refunded'
        },
        order: {
            payment_status: 'partially_refunded'
        },
        refunds: [{
            id: '1',
            refund_ref: 'completed-1',
            amount: '20.00',
            status: 'completed'
        }]
    });

    const result = await f.service.reserve(
        request('r2', '80.00')
    );

    assert.equal(result.amount, '80.00');
});

test('invalid refund amounts are rejected', async () => {
    const f = fixture();

    for (const amount of ['0', '-1', '1.001', 'abc']) {
        await assert.rejects(
            f.service.reserve(request('r1', amount))
        );
    }

    assert.equal(f.refunds.length, 0);
});

test('valid refund signature creates evidence only', async () => {
    const f = fixture();

    const result = await f.service.ingest(notification());

    assert.equal(result.accepted, true);
    assert.equal(result.status, 'needs_reconciliation');
    assert.equal(f.calls.length, 1);
    assert.equal(f.refunds.length, 0);
    assert.equal(f.payment.payment_status, 'paid');
});

test('invalid refund signature never reaches database', async () => {
    const f = fixture();

    await assert.rejects(
        f.service.ingest({
            ...notification(),
            orderId: 'tampered'
        }),
        /Invalid refund signature/
    );

    assert.equal(f.calls.length, 0);
});

test('refund transaction aliases are supported', async () => {
    const f = fixture();

    const data = notification();

    data.payableRefundTxId = data.refundTransactionId;

    delete data.refundTransactionId;

    const result = await f.service.ingest(data);

    assert.equal(result.accepted, true);
});

test('conflicting transaction aliases are rejected', async () => {
    const f = fixture();

    await assert.rejects(
        f.service.ingest({
            ...notification(),
            payableRefundTxId: 'different'
        }),
        /Conflicting refund identifiers/
    );

    assert.equal(f.calls.length, 0);
});

test('unsigned amount and status never settle refunds', async () => {
    const f = fixture();

    const result = await f.service.ingest({
        ...notification(),
        refundAmount: '100.00',
        status: 'SUCCESS'
    });

    assert.equal(result.status, 'needs_reconciliation');
    assert.equal(f.payment.payment_status, 'paid');
    assert.equal(f.order.payment_status, 'paid');

    assert.equal(
        Object.hasOwn(f.calls[0], 'refundAmount'),
        false
    );

    assert.equal(
        Object.hasOwn(f.calls[0], 'status'),
        false
    );
});

test('duplicate refund notifications use stable digest', async () => {
    const f = fixture();

    const first = await f.service.ingest(notification());
    const second = await f.service.ingest(notification());

    assert.equal(first.digest, second.digest);

    assert.match(
        f.calls[0].sql,
        /ON DUPLICATE KEY UPDATE id = id/
    );
});

test('unknown provider order evidence is retained', async () => {
    const f = fixture();

    const result = await f.service.ingest(
        notification({ orderId: 'unknown-order' })
    );

    assert.equal(result.status, 'needs_reconciliation');
    assert.equal(f.calls[0].orderId, 'unknown-order');
});
