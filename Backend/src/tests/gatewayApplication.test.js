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

test('checkout inactivity uses the local threshold and never changes the gateway status', async () => {
    const { readPaymentOutcome } = require('../services/gatewayPaymentOutcome');
    const order = { id: 1, order_type: 'online', status: 'pending', payment_status: 'unpaid',
        total_amount: '10.00', created_at: new Date('2026-01-01T00:00:00Z') };
    const payment = { order_id: 1, payment_method: 'card', payment_status: 'pending', amount: '10.00' };
    const threshold = order.created_at.getTime() + 60_000;
    const options = { order, payment, attempts: [], env: { PAYABLE_CHECKOUT_INACTIVITY_MINUTES: '1' } };
    assert.deepEqual(await readPaymentOutcome({ ...options, now: () => threshold - 1 }),
        { gatewayStatus: 'not_started', reconciliationRequired: false });
    assert.deepEqual(await readPaymentOutcome({ ...options, now: () => threshold }),
        { gatewayStatus: 'not_started', reconciliationRequired: false, checkoutActivity: 'inactive' });
    assert.equal((await readPaymentOutcome({ ...options, order: { ...order, payment_status: 'paid' },
        now: () => threshold })).checkoutActivity, undefined);
});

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
            transaction: async (options, callback) => {
                assert.equal(
                    options.isolationLevel,
                    'REPEATABLE READ'
                );

                return callback({ testTransaction: true });
            },
            query: async () => {
                calls.query++;
                return [];
            }
        },
        Order: {
            findByPk: async id =>
                String(id) === order.id ? order : null
        },
        Customer: {
            findByPk: async id => String(id) === order.customer_id
                ? { id: order.customer_id, email: 'account@example.com' }
                : null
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

test('registered customer account email fills a missing order email snapshot', async () => {
    const f = fixture();
    f.order.customer_email = null;

    await assert.rejects(f.app.createSession({
        orderId: '10',
        principal: customer
    }), error => error.code === 'PAYMENT_REVIEW_REQUIRED');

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

test('verified webhook is durably ingested while actual settlement is disabled', async () => {
    const f = fixture();

    assert.deepEqual(
        await f.app.ingestWebhook(notification()),
        { accepted: true, settled: false, settlementStatus: 'disabled' }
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


function confirmedAttempt(f, changes = {}) {
    f.payment.payment_status = 'paid';
    f.payment.transaction_reference = 'provider-tx-1';
    f.order.payment_status = 'paid';

    return {
        order_id: f.order.id,
        provider: 'payable',
        environment: 'sandbox',
        status: 'confirmed',
        expected_amount: '10.00',
        currency: 'LKR',
        provider_transaction_id: 'provider-tx-1',
        ...changes
    };
}

test('status reads use one transaction snapshot', async () => {
    const f = fixture();
    const transaction = {};
    const observed = [];

    f.models.sequelize.transaction = async (options, callback) => {
        assert.equal(options.isolationLevel, 'REPEATABLE READ');
        return callback(transaction);
    };

    f.models.Order.findByPk = async (id, options) => {
        observed.push(options.transaction);
        return f.order;
    };

    f.models.Payment.findAll = async options => {
        observed.push(options.transaction);
        return [f.payment];
    };

    f.models.GatewayPaymentAttempt.findAll = async options => {
        observed.push(options.transaction);

        assert.deepEqual(options.where, {
            [require('sequelize').Op.or]: [{ payment_id: f.payment.id }, { order_id: f.order.id }]
        });

        return [];
    };

    await f.app.getStatus({
        orderId: '10', principal: customer
    });

    assert.equal(observed.length, 3);

    for (const value of observed) {
        assert.equal(value, transaction);
    }

    assert.equal(f.calls.fetch, 0);
});

test('guest authorization shares the status transaction', async () => {
    const f = fixture();
    f.order.customer_id = null;

    f.models.GuestCheckoutSession.findOne = async options => {
        assert.equal(options.transaction.testTransaction, true);
        return f.session;
    };

    f.models.GuestCheckoutIdempotency.findOne = async options => {
        assert.equal(options.transaction.testTransaction, true);
        return { order_id: '10' };
    };

    const result = await f.app.getStatus({
        orderId: '10', principal: guest
    });

    assert.equal(result.gatewayStatus, 'not_started');
});

test('unsafe and overflowing identifiers are rejected', async () => {
    const f = fixture();

    for (const orderId of [
        Number.MAX_SAFE_INTEGER + 1,
        '18446744073709551616',
        '99999999999999999999',
        ['10'],
        { toString: () => '10' }
    ]) {
        await assert.rejects(
            f.app.getStatus({ orderId, principal: customer }),
            { code: 'ORDER_UNAVAILABLE' }
        );
    }

    assert.equal(f.calls.payment, 0);
});

test('consistent confirmed payment is recoverable', async () => {
    const f = fixture();
    const attempt = confirmedAttempt(f);

    f.models.GatewayPaymentAttempt.findAll =
        async () => [attempt];

    const result = await f.app.getStatus({
        orderId: '10', principal: customer
    });

    assert.equal(result.gatewayStatus, 'confirmed');
    assert.equal(f.calls.fetch, 0);
});

for (const [name, changes] of [
    ['different environment', { environment: 'live' }],
    ['different provider', { provider: 'other' }],
    ['different order', { order_id: '99' }],
    ['different amount', { expected_amount: '11.00' }],
    ['different currency', { currency: 'USD' }],
    ['missing transaction', { provider_transaction_id: null }],
    ['conflicting transaction', {
        provider_transaction_id: 'different-tx'
    }]
]) {
    test(name + ' requires reconciliation', async () => {
        const f = fixture();
        const attempt = confirmedAttempt(f, changes);

        f.models.GatewayPaymentAttempt.findAll =
            async () => [attempt];

        const result = await f.app.getStatus({
            orderId: '10', principal: customer
        });

        assert.equal(
            result.gatewayStatus,
            'needs_reconciliation'
        );
    });
}

test('multiple attempts across scopes require review', async () => {
    const f = fixture();
    const attempt = confirmedAttempt(f);

    f.models.GatewayPaymentAttempt.findAll = async () => [
        attempt,
        { ...attempt, environment: 'live' }
    ];

    const result = await f.app.getStatus({
        orderId: '10', principal: customer
    });

    assert.equal(result.gatewayStatus, 'needs_reconciliation');
});

test('confirmed attempt with unpaid order requires review', async () => {
    const f = fixture();
    const attempt = confirmedAttempt(f);

    f.order.payment_status = 'unpaid';

    f.models.GatewayPaymentAttempt.findAll =
        async () => [attempt];

    const result = await f.app.getStatus({
        orderId: '10', principal: customer
    });

    assert.equal(result.gatewayStatus, 'needs_reconciliation');
});

test('cancelled order without attempt requires review', async () => {
    const f = fixture();
    f.order.status = 'cancelled';

    const result = await f.app.getStatus({
        orderId: '10', principal: customer
    });

    assert.equal(result.gatewayStatus, 'needs_reconciliation');
});

test('amount mismatch without attempt requires review', async () => {
    const f = fixture();
    f.payment.amount = '11.00';

    const result = await f.app.getStatus({
        orderId: '10', principal: customer
    });

    assert.equal(result.gatewayStatus, 'needs_reconciliation');
});

test('paid order without gateway attempt requires review', async () => {
    const f = fixture();

    f.order.payment_status = 'paid';
    f.payment.payment_status = 'paid';

    const result = await f.app.getStatus({
        orderId: '10', principal: customer
    });

    assert.equal(result.gatewayStatus, 'needs_reconciliation');
});

test('consistent refunded payment remains recoverable', async () => {
    const f = fixture();
    const attempt = confirmedAttempt(f);

    f.order.payment_status = 'refunded';
    f.payment.payment_status = 'refunded';

    f.models.GatewayPaymentAttempt.findAll =
        async () => [attempt];

    const result = await f.app.getStatus({
        orderId: '10', principal: customer
    });

    assert.equal(result.gatewayStatus, 'confirmed');
    assert.equal(result.paymentStatus, 'refunded');
});

// RECOVERY APPLICATION INTEGRATION TESTS

const recoveryPrincipal = {
    type: 'recovery',
    token: 'b'.repeat(64)
};

test('recovery authorizes guest status within the read transaction', async () => {
    const f = fixture();

    f.order.customer_id = null;

    const observedQueries = [];

    f.models.sequelize.query = async (sql, options) => {
        f.calls.query++;
        observedQueries.push({ sql, options });

        return [[{ id: '1' }], {}];
    };

    const result = await f.app.getStatus({
        orderId: '10',
        principal: recoveryPrincipal
    });

    assert.equal(result.orderId, '10');
    assert.equal(result.gatewayStatus, 'not_started');
    assert.equal(result.paymentStatus, 'pending');
    assert.equal(f.calls.query, 1);
    assert.equal(f.calls.fetch, 0);

    assert.equal(observedQueries.length, 1);

    const { sql, options } = observedQueries[0];

    assert.match(sql, /gateway_recovery_tokens/i);
    assert.match(sql, /SELECT/i);
    assert.equal(options.transaction.testTransaction, true);
});

test('recovery rejects unknown or expired credentials', async () => {
    const f = fixture();

    f.order.customer_id = null;

    f.models.sequelize.query = async () => {
        f.calls.query++;
        return [];
    };

    await assert.rejects(
        f.app.getStatus({
            orderId: '10',
            principal: recoveryPrincipal
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.query, 1);
    assert.equal(f.calls.payment, 0);
    assert.equal(f.calls.fetch, 0);
});

test('recovery cannot access a registered customer order', async () => {
    const f = fixture();

    await assert.rejects(
        f.app.getStatus({
            orderId: '10',
            principal: recoveryPrincipal
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.query, 0);
    assert.equal(f.calls.payment, 0);
    assert.equal(f.calls.fetch, 0);
});

test('recovery cannot initiate a payment session', async () => {
    const f = fixture();

    f.order.customer_id = null;

    await assert.rejects(
        f.app.createSession({
            orderId: '10',
            principal: recoveryPrincipal
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.query, 0);
    assert.equal(f.calls.payment, 0);
    assert.equal(f.calls.fetch, 0);
});

test('recovery cannot issue another recovery credential', async () => {
    const f = fixture();

    f.order.customer_id = null;

    await assert.rejects(
        f.app.issueRecovery({
            orderId: '10',
            principal: recoveryPrincipal
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.query, 0);
    assert.equal(f.calls.fetch, 0);
});

test('malformed recovery token is rejected before database lookup', async () => {
    const f = fixture();

    f.order.customer_id = null;

    await assert.rejects(
        f.app.getStatus({
            orderId: '10',
            principal: {
                type: 'recovery',
                token: 'invalid'
            }
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.query, 0);
    assert.equal(f.calls.payment, 0);
    assert.equal(f.calls.fetch, 0);
});

test('recovery database failure is sanitized', async () => {
    const f = fixture();

    f.order.customer_id = null;

    f.models.sequelize.query = async () => {
        throw new Error('PRIVATE_DATABASE_DETAILS');
    };

    await assert.rejects(
        f.app.getStatus({
            orderId: '10',
            principal: recoveryPrincipal
        }),
        error => {
            assert.equal(error.code, 'ORDER_UNAVAILABLE');
            assert.doesNotMatch(
                error.message,
                /PRIVATE_DATABASE_DETAILS/
            );
            return true;
        }
    );

    assert.equal(f.calls.payment, 0);
    assert.equal(f.calls.fetch, 0);
});

test('recovery cannot authorize an unrelated order identifier', async () => {
    const f = fixture();

    f.order.customer_id = null;

    await assert.rejects(
        f.app.getStatus({
            orderId: '11',
            principal: recoveryPrincipal
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.query, 0);
    assert.equal(f.calls.payment, 0);
    assert.equal(f.calls.fetch, 0);
});


// PAYABLE_RETURN_AUTH_TESTS

function liveReturnFixture(changes = {}) {
    const { liveSdkEnv, identity } =
        require('./fixtures/payableLiveFixture');

    const f = fixture();

    f.models.sequelize.query = async () => [[identity], {}];

    f.models.sequelize.transaction = async (
        options, callback
    ) => {
        assert.equal(
            options.isolationLevel,
            'REPEATABLE READ'
        );

        return callback({
            sequelize: f.models.sequelize,
            testTransaction: true,
            finished: undefined
        });
    };

    f.app = createGatewayApplication({
        ...f.options,
        env: liveSdkEnv({
            PAYABLE_LIVE_CHECKOUT_ENABLED: 'false',
            PAYABLE_RETURN_VERIFICATION_ENABLED: 'true',
            ...changes
        })
    });

    return f;
}

test('return verification is disabled by default', async () => {
    const f = liveReturnFixture({
        PAYABLE_RETURN_VERIFICATION_ENABLED: undefined
    });

    await assert.rejects(
        f.app.verifyPayment({
            orderId: '10',
            principal: customer
        }),
        { code: 'GATEWAY_UNAVAILABLE' }
    );

    assert.equal(f.calls.fetch, 0);
});

test('return verification rejects another customer', async () => {
    const f = liveReturnFixture();

    await assert.rejects(
        f.app.verifyPayment({
            orderId: '10',
            principal: {
                type: 'customer',
                customerId: '999'
            }
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.fetch, 0);
});

test('return verification rejects missing authorization', async () => {
    const f = liveReturnFixture();

    await assert.rejects(
        f.app.verifyPayment({ orderId: '10' }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.fetch, 0);
});

test('return verification rejects recovery principal', async () => {
    const f = liveReturnFixture();

    f.order.customer_id = null;

    await assert.rejects(
        f.app.verifyPayment({
            orderId: '10',
            principal: {
                type: 'recovery',
                token
            }
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.fetch, 0);
});

test('return verification rejects incorrect guest token', async () => {
    const f = liveReturnFixture();

    f.order.customer_id = null;

    await assert.rejects(
        f.app.verifyPayment({
            orderId: '10',
            principal: {
                type: 'guest',
                token: 'b'.repeat(64)
            }
        }),
        { code: 'ORDER_UNAVAILABLE' }
    );

    assert.equal(f.calls.fetch, 0);
});

test('authorized customer without eligible attempt makes no request', async () => {
    const f = liveReturnFixture();

    assert.deepEqual(
        await f.app.verifyPayment({
            orderId: '10',
            principal: customer
        }),
        { checked: false, settled: false }
    );

    assert.equal(f.calls.fetch, 0);
});

test('authorized guest without eligible attempt makes no request', async () => {
    const f = liveReturnFixture();

    f.order.customer_id = null;

    assert.deepEqual(
        await f.app.verifyPayment({
            orderId: '10',
            principal: guest
        }),
        { checked: false, settled: false }
    );

    assert.equal(f.calls.fetch, 0);
});
