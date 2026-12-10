'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGatewayOrchestration } =
    require('../services/gatewayOrchestrationService');

const origin = 'https://sandboxipgpayment.payable.lk';

const env = {
    PAYABLE_ENABLED: 'true',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_BASE_URL: origin,
    PAYABLE_CURRENCY: 'LKR',
    PAYABLE_ORIGIN_DOMAIN: 'https://shop.example',
    PAYABLE_RETURN_URL: 'https://shop.example/return',
    PAYABLE_WEBHOOK_URL: 'https://shop.example/payment',
    PAYABLE_REFUND_WEBHOOK_URL: 'https://shop.example/refund',
    PAYABLE_MERCHANT_KEY: 'test-merchant',
    PAYABLE_MERCHANT_TOKEN: 'test-token',
    PAYABLE_BUSINESS_KEY: 'test-business',
    PAYABLE_BUSINESS_TOKEN: 'test-business-token'
};

const customerDetails = {
    logoUrl: 'https://shop.example/logo.png',
    orderDescription: 'Test order',
    customerFirstName: 'Test',
    customerLastName: 'Customer',
    customerMobilePhone: '123456789',
    customerEmail: 'test@example.org',
    billingAddressStreet: 'Street',
    billingAddressCity: 'City',
    billingAddressCountry: 'LK',
    billingAddressPostcodeZip: '12345'
};

function fixture(options = {}) {
    const calls = [];
    let attempt;
    let tail = Promise.resolve();

    const order = {
        id: 1,
        order_type: 'online',
        status: 'pending',
        payment_status: 'unpaid',
        total_amount: '10.00',
        ...options.order
    };

    const payment = {
        id: 1,
        order_id: 1,
        payment_method: 'card',
        payment_status: 'pending',
        amount: '10.00',
        ...options.payment
    };

    const models = {
        sequelize: {
            transaction(fn) {
                const run = tail.then(() =>
                    fn({ LOCK: { UPDATE: 'UPDATE' } })
                );

                tail = run.catch(() => {});
                return run;
            }
        },
        Order: {
            findByPk: async () => order
        },
        Payment: {
            findByPk: async () => payment,
            findAll: async () => options.payments || [payment]
        },
        GatewayPaymentAttempt: {
            findOne: async () => attempt,
            create: async values => {
                attempt = {
                    id: 1,
                    ...values,
                    async update(changes) {
                        if (options.failPersistence) {
                            throw new Error('Database unavailable');
                        }

                        Object.assign(this, changes);
                        return this;
                    }
                };

                return attempt;
            }
        }
    };

    const service = createGatewayOrchestration({
        models,
        env,
        fetchImpl: async (url, init) => {
            calls.push({
                url,
                body: JSON.parse(init.body)
            });

            if (url.endsWith('/auth/direct-api')) {
                return Response.json({
                    tokenType: 'Bearer',
                    accessToken: 'test-token',
                    expiresIn: '300'
                });
            }

            if (options.networkFailure) {
                throw new Error('Connection lost');
            }

            if (options.invalidResponse) {
                return Response.json({});
            }

            return Response.json({
                status: 'PENDING',
                uid: 'session-ref',
                statusIndicator: 'indicator',
                paymentPage: origin +
                    '/ipg/sandbox/?uid=session-ref'
            });
        }
    });

    return {
        service,
        calls,
        order,
        payment,
        attempt: () => attempt,
        run: () => service.createSession({
            paymentId: 1,
            customerDetails
        })
    };
}

test('disabled gateway rejects construction', () => {
    assert.throws(() => createGatewayOrchestration({
        env: {},
        models: {}
    }), /disabled/);
});

test('explicit transport is mandatory', () => {
    assert.throws(() => createGatewayOrchestration({
        env,
        models: {}
    }), /transport/);
});

test('live orchestration remains blocked', () => {
    assert.throws(() => createGatewayOrchestration({
        env: {
            ...env,
            PAYABLE_ENVIRONMENT: 'live',
            PAYABLE_LIVE_ENABLED: 'true',
            PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk'
        },
        models: {},
        fetchImpl: assert.fail
    }), /sandbox/);
});

test('valid session uses reserved invoice and exact amount', async () => {
    const f = fixture();
    const result = await f.run();

    assert.equal(result.status, 'awaiting_payment');
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].body.amount, '10.00');

    assert.equal(
        f.calls[1].body.invoiceId,
        f.attempt().merchant_invoice_ref
    );

    assert.equal(f.attempt().status, 'awaiting_payment');
    assert.equal(f.attempt().provider_order_id, undefined);
    assert.equal(f.payment.payment_status, 'pending');
    assert.equal(f.order.payment_status, 'unpaid');
});

test('ineligible orders never contact provider', async () => {
    for (const order of [
        { status: 'cancelled' },
        { status: 'confirmed' },
        { payment_status: 'paid' },
        { order_type: 'manual' }
    ]) {
        const f = fixture({ order });
        await assert.rejects(f.run(), /Ineligible/);
        assert.equal(f.calls.length, 0);
    }
});

test('ineligible payments never contact provider', async () => {
    for (const payment of [
        { payment_method: 'cash' },
        { payment_status: 'paid' },
        { payment_status: 'unpaid' }
    ]) {
        const f = fixture({ payment });
        await assert.rejects(f.run(), /Ineligible/);
        assert.equal(f.calls.length, 0);
    }
});

test('amount mismatch prevents dispatch', async () => {
    const f = fixture({
        payment: { amount: '9.99' }
    });

    await assert.rejects(f.run(), /amount mismatch/);
    assert.equal(f.calls.length, 0);
});

test('multiple payment records require reconciliation', async () => {
    const f = fixture({
        payments: [{ id: 1 }, { id: 2 }]
    });

    await assert.rejects(f.run(), /reconciliation/);
    assert.equal(f.calls.length, 0);
});

test('concurrent requests reserve only one session', async () => {
    const f = fixture();

    const results = await Promise.allSettled([
        f.run(),
        f.run()
    ]);

    assert.equal(
        results.filter(r => r.status === 'fulfilled').length,
        1
    );

    assert.equal(f.calls.length, 2);
});

test('network failure blocks automatic redispatch', async () => {
    const f = fixture({ networkFailure: true });

    await assert.rejects(f.run(), {
        code: 'RECONCILIATION_REQUIRED'
    });

    assert.equal(f.attempt().status, 'unknown');
    assert.equal(f.attempt().error_code, 'NETWORK_ERROR');

    await assert.rejects(f.run(), /Existing attempt/);
    assert.equal(f.calls.length, 2);
});

test('invalid provider response blocks redispatch', async () => {
    const f = fixture({ invalidResponse: true });

    await assert.rejects(f.run(), {
        code: 'RECONCILIATION_REQUIRED'
    });

    assert.equal(f.attempt().status, 'unknown');

    await assert.rejects(f.run(), /Existing attempt/);
    assert.equal(f.calls.length, 2);
});

test('persistence failure preserves dispatch reservation', async () => {
    const f = fixture({ failPersistence: true });

    await assert.rejects(f.run(), {
        code: 'RECONCILIATION_REQUIRED'
    });

    assert.equal(f.attempt().status, 'session_requested');

    await assert.rejects(f.run(), /Existing attempt/);
    assert.equal(f.calls.length, 2);
});

test('terminal attempt cannot silently release dispatch hold', async () => {
    const f = fixture();

    await f.run();
    f.attempt().status = 'expired';

    await assert.rejects(f.run(), /Existing attempt/);
    assert.equal(f.calls.length, 2);
});

test('untrusted logo URL is rejected before reservation', async () => {
    const f = fixture();

    await assert.rejects(f.service.createSession({
        paymentId: 1,
        customerDetails: {
            ...customerDetails,
            logoUrl: 'https://other.example/logo.png'
        }
    }), /logo URL/);

    assert.equal(f.calls.length, 0);
    assert.equal(f.attempt(), undefined);
});
