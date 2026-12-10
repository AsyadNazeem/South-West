'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const {
    createGatewayApplication
} = require('../services/gatewayApplicationService');

const env = {
    PAYABLE_APPLICATION_ENABLED: 'true',
    PAYABLE_ENABLED: 'true',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_BASE_URL: 'https://sandboxipgpayment.payable.lk',
    PAYABLE_CURRENCY: 'LKR',
    PAYABLE_ORIGIN_DOMAIN: 'https://shop.example',
    PAYABLE_RETURN_URL: 'https://shop.example/return',
    PAYABLE_WEBHOOK_URL: 'https://shop.example/payment',
    PAYABLE_REFUND_WEBHOOK_URL: 'https://shop.example/refund',
    PAYABLE_LOGO_URL: 'https://shop.example/logo.png',
    PAYABLE_MERCHANT_KEY: 'test-merchant',
    PAYABLE_MERCHANT_TOKEN: 'test-token',
    PAYABLE_BUSINESS_KEY: 'test-business',
    PAYABLE_BUSINESS_TOKEN: 'test-business-token'
};

const token = 'a'.repeat(64);

function fixture() {
    const order = {
        id: '10',
        customer_id: '20',
        customer_email: 'test@example.com',
        order_number: 'TEST-10',
        order_type: 'online',
        status: 'pending',
        payment_status: 'unpaid',
        total_amount: '10.00'
    };

    const payment = {
        id: '30',
        order_id: '10',
        payment_method: 'card',
        payment_status: 'pending',
        amount: '10.00'
    };

    const session = {
        id: '40',
        consumed_at: new Date(1000),
        expires_at: new Date(100000)
    };

    const address = {
        address_type: 'shipping',
        recipient_name: 'Test Customer',
        phone: '0770000000',
        address_line_1: 'Test Street',
        city: 'Colombo',
        country: 'Sri Lanka',
        postal_code: '00100'
    };

    const calls = {
        fetch: 0,
        query: 0,
        payment: 0
    };

    const models = {
        sequelize: {
            query: async () => {
                calls.query++;
            }
        },
        Order: {
            findByPk: async id =>
                String(id) === order.id ? order : null
        },
        Payment: {
            findAll: async () => {
                calls.payment++;
                return [payment];
            }
        },
        OrderAddress: {
            findAll: async () => [address]
        },
        GuestCheckoutSession: {
            findOne: async ({ where }) =>
                where.token_hash === createHash('sha256')
                    .update(token).digest('hex')
                    ? session : null
        },
        GuestCheckoutIdempotency: {
            findOne: async ({ where }) =>
                String(where.order_id) === '10' &&
                String(where.guest_checkout_session_id) === '40'
                    ? { order_id: '10' } : null
        },
        GatewayPaymentAttempt: {
            findAll: async () => []
        }
    };

    const options = {
        models,
        env,
        now: () => 5000,
        fetchImpl: async () => {
            calls.fetch++;
            throw new Error('Network forbidden in test');
        }
    };

    return {
        order, payment, session, address,
        calls, models, options,
        app: createGatewayApplication(options)
    };
}

const customer = {
    type: 'customer',
    customerId: '20'
};

const guest = {
    type: 'guest',
    token
};

function notification() {
    const data = {
        merchantKey: 'test-merchant',
        payableOrderId: 'provider-order-1',
        payableTransactionId: 'provider-transaction-1',
        payableAmount: '10.00',
        payableCurrency: 'LKR',
        invoiceNo: 'invoice-1',
        statusCode: '9001'
    };

    const hash = value => createHash('sha512')
        .update(value).digest('hex').toUpperCase();

    data.checkValue = hash([
        ...Object.values(data),
        hash(env.PAYABLE_MERCHANT_TOKEN)
    ].join('|'));

    return data;
}

test('application gate defaults to disabled', () => {
    assert.throws(
        () => createGatewayApplication({ models: {}, env: {} }),
        { code: 'GATEWAY_UNAVAILABLE' }
    );
});

test('provider must also be enabled', () => {
    const f = fixture();

    assert.throws(() => createGatewayApplication({
        ...f.options,
        env: { ...env, PAYABLE_ENABLED: 'false' }
    }), { code: 'GATEWAY_UNAVAILABLE' });
});

test('customer can retrieve own payment status', async () => {
    const f = fixture();

    const result = await f.app.getStatus({
        orderId: '10',
        principal: customer
    });

    assert.equal(result.paymentStatus, 'pending');
    assert.equal(result.gatewayStatus, 'not_started');
    assert.equal(result.orderPaymentStatus, 'unpaid');
    assert.equal(f.calls.fetch, 0);
});

test('customer cannot access another customer order', async () => {
    const f = fixture();

    await assert.rejects(f.app.getStatus({
        orderId: '10',
        principal: { type: 'customer', customerId: '21' }
    }), { code: 'ORDER_UNAVAILABLE' });

    assert.equal(f.calls.payment, 0);
});

test('missing principal is rejected', async () => {
    const f = fixture();

    await assert.rejects(f.app.getStatus({
        orderId: '10'
    }), { code: 'ORDER_UNAVAILABLE' });
});

test('guest cannot access registered customer order', async () => {
    const f = fixture();

    await assert.rejects(f.app.getStatus({
        orderId: '10', principal: guest
    }), { code: 'ORDER_UNAVAILABLE' });
});

test('guest can access order linked to consumed session', async () => {
    const f = fixture();
    f.order.customer_id = null;

    const result = await f.app.getStatus({
        orderId: '10', principal: guest
    });

    assert.equal(result.orderId, '10');
});

test('wrong guest token is rejected', async () => {
    const f = fixture();
    f.order.customer_id = null;

    await assert.rejects(f.app.getStatus({
        orderId: '10',
        principal: { type: 'guest', token: 'b'.repeat(64) }
    }), { code: 'ORDER_UNAVAILABLE' });
});

test('expired guest session is rejected', async () => {
    const f = fixture();
    f.order.customer_id = null;
    f.session.expires_at = new Date(100);

    await assert.rejects(f.app.getStatus({
        orderId: '10', principal: guest
    }), { code: 'ORDER_UNAVAILABLE' });
});

test('unconsumed guest session is rejected', async () => {
    const f = fixture();
    f.order.customer_id = null;
    f.session.consumed_at = null;

    await assert.rejects(f.app.getStatus({
        orderId: '10', principal: guest
    }), { code: 'ORDER_UNAVAILABLE' });
});

test('guest session without order association is rejected', async () => {
    const f = fixture();
    f.order.customer_id = null;
    f.models.GuestCheckoutIdempotency.findOne = async () => null;

    await assert.rejects(f.app.getStatus({
        orderId: '10', principal: guest
    }), { code: 'ORDER_UNAVAILABLE' });
});

test('COD cannot enter card orchestration', async () => {
    const f = fixture();
    f.payment.payment_method = 'cash';

    await assert.rejects(f.app.createSession({
        orderId: '10', principal: customer
    }), { code: 'PAYMENT_UNAVAILABLE' });

    assert.equal(f.calls.fetch, 0);
});

test('unpaid legacy card cannot dispatch automatically', async () => {
    const f = fixture();
    f.payment.payment_status = 'unpaid';

    await assert.rejects(f.app.createSession({
        orderId: '10', principal: customer
    }), { code: 'PAYMENT_UNAVAILABLE' });

    assert.equal(f.calls.fetch, 0);
});

test('amount mismatch prevents dispatch', async () => {
    const f = fixture();
    f.payment.amount = '11.00';

    await assert.rejects(f.app.createSession({
        orderId: '10', principal: customer
    }), { code: 'PAYMENT_UNAVAILABLE' });

    assert.equal(f.calls.fetch, 0);
});

test('cancelled order cannot dispatch', async () => {
    const f = fixture();
    f.order.status = 'cancelled';

    await assert.rejects(f.app.createSession({
        orderId: '10', principal: customer
    }), { code: 'PAYMENT_UNAVAILABLE' });

    assert.equal(f.calls.fetch, 0);
});

test('missing trusted address prevents dispatch', async () => {
    const f = fixture();
    f.address.postal_code = '';

    await assert.rejects(f.app.createSession({
        orderId: '10', principal: customer
    }), { code: 'CUSTOMER_DETAILS_REQUIRED' });

    assert.equal(f.calls.fetch, 0);
});

test('multiple payments are rejected', async () => {
    const f = fixture();

    f.models.Payment.findAll = async () => [
        f.payment, { ...f.payment, id: '31' }
    ];

    await assert.rejects(f.app.createSession({
        orderId: '10', principal: customer
    }), { code: 'PAYMENT_UNAVAILABLE' });
});

test('verified webhook is ingested without settling order', async () => {
    const f = fixture();

    assert.deepEqual(
        await f.app.ingestWebhook(notification()),
        { accepted: true }
    );

    assert.equal(f.calls.query, 1);
    assert.equal(f.order.payment_status, 'unpaid');
    assert.equal(f.payment.payment_status, 'pending');
    assert.equal(f.calls.fetch, 0);
});

test('invalid webhook signature is rejected', async () => {
    const f = fixture();
    const data = notification();
    data.payableAmount = '20.00';

    await assert.rejects(
        f.app.ingestWebhook(data),
        { code: 'WEBHOOK_NOT_ACCEPTED' }
    );

    assert.equal(f.calls.query, 0);
});

test('numeric webhook status is not silently coerced', async () => {
    const f = fixture();
    const data = notification();
    data.statusCode = 9001;

    await assert.rejects(
        f.app.ingestWebhook(data),
        { code: 'WEBHOOK_NOT_ACCEPTED' }
    );
});

test('database error does not expose internal details', async () => {
    const f = fixture();

    f.models.sequelize.query = async () => {
        throw new Error('Sensitive database diagnostic');
    };

    await assert.rejects(
        f.app.ingestWebhook(notification()),
        { code: 'WEBHOOK_NOT_ACCEPTED' }
    );
});
