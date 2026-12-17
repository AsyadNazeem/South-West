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
            ...options.database,
            transaction(fn) {
                const run = tail.then(() =>
                    fn({ LOCK: { UPDATE: 'UPDATE' }, sequelize: this })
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
            unscoped() { return this; },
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
        env: options.env || env,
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
                paymentPage: options.env?.PAYABLE_ENVIRONMENT === 'live'
                    ? 'https://ipgpayment.payable.lk/ipg/pro/?uid=session-ref'
                    : origin + '/ipg/sandbox/?uid=session-ref'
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
            customerDetails: options.customerDetails || customerDetails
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

    assert.match(
        f.attempt().merchant_invoice_ref,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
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

test('staging Direct dispatch checks runtime database identity and persists separate provenance', async () => {
    const { STAGING_RUNTIME } = require('../config/stagingEnvironment');
    const stagingEnv = {
        PAYABLE_SESSION_ENCRYPTION_KEY: 'ab'.repeat(32),
        ...env, APP_ENV: 'staging', NODE_ENV: 'production', DB_HOST: 'localhost', DB_PORT: '3306',
        DB_NAME: 'southwes_staging', DB_USER: 'southwes_stgapp', PAYABLE_TRANSPORT: 'direct_api',
        PAYABLE_SDK_ENABLED: 'false', PAYABLE_STAGING_SDK_ENABLED: 'false', PAYABLE_STAGING_DIRECT_API_ENABLED: 'true',
        PAYABLE_APPLICATION_ENABLED: 'true', PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true',
        PAYABLE_ADMIN_ENABLED: 'false', PAYABLE_TEST_ACTUAL_SETTLEMENT: 'false', LOCAL_CARD_PREVIEW: 'false',
        PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false', PAYABLE_LIVE_ENABLED: 'false', SANDBOX_DISABLE_EMAILS: 'true',
        CUSTOMER_APP_URL: STAGING_RUNTIME.customerOrigin, PUBLIC_API_URL: STAGING_RUNTIME.apiOrigin,
        PAYABLE_ORIGIN_DOMAIN: STAGING_RUNTIME.customerOrigin,
        PAYABLE_SANDBOX_CALLBACK_ORIGIN: STAGING_RUNTIME.customerOrigin,
        PAYABLE_RETURN_URL: STAGING_RUNTIME.customerOrigin + '/payment-result', PAYABLE_CANCEL_URL: '',
        PAYABLE_WEBHOOK_URL: STAGING_RUNTIME.apiOrigin + '/api/gateway/webhooks/payment',
        PAYABLE_LOGO_URL: STAGING_RUNTIME.customerOrigin + '/SWLogo.png', PAYABLE_REFUND_WEBHOOK_URL: ''
    };
    const options = {
        env: stagingEnv, customerDetails: { ...customerDetails, logoUrl: stagingEnv.PAYABLE_LOGO_URL },
        database: {
            options: { host: 'localhost', port: 3306, dialect: 'mysql' },
            config: { host: 'localhost', port: 3306, database: 'southwes_staging', username: 'southwes_stgapp' },
            async query(sql) {
                assert.match(sql, /CURRENT_USER/);
                return [{ database_name: 'southwes_staging', authenticated_user: 'southwes_stgapp@localhost', server_port: 3306 }];
            }
        }
    };
    const staging = fixture(options);
    assert.equal((await staging.run()).status, 'awaiting_payment');
    assert.equal(staging.attempt().provenance, 'payable_direct_sandbox');

    assert.equal(staging.attempt().provider_session_uid, 'session-ref');

    const encrypted = staging.attempt().provider_status_indicator;

    assert.match(encrypted, /^v1:/);
    assert.notEqual(encrypted, 'indicator');

    assert.equal(
        require('../services/gatewaySessionCrypto').decryptIndicator(
            encrypted,
            `payable:sandbox:${staging.attempt().id}:session-ref`,
            stagingEnv
        ),
        'indicator'
    );


    const reference = staging.attempt().merchant_invoice_ref;

    assert.match(reference, /^SW[0-9a-f]{18}$/);
    assert.equal(reference.length, 20);
    assert.equal(staging.calls[1].body.invoiceId, reference);
    assert.equal(staging.calls[1].body.amount, '10.00');

    const { paymentSignature } = require('../services/payableSignatureService');

    assert.equal(
        staging.calls[1].body.checkValue,
        paymentSignature(
            staging.calls[1].body,
            stagingEnv.PAYABLE_MERCHANT_TOKEN
        )
    );

    const second = fixture(options);
    await second.run();

    assert.match(
        second.attempt().merchant_invoice_ref,
        /^SW[0-9a-f]{18}$/
    );

    assert.notEqual(
        second.attempt().merchant_invoice_ref,
        reference
    );

    assert.equal(staging.payment.payment_status, 'pending');
    assert.deepEqual(staging.calls.map(call => call.url), [
        origin + '/ipg/auth/direct-api', origin + '/ipg/sandbox/direct-api'
    ]);
    await assert.rejects(staging.run());
    assert.equal(staging.calls.length, 2);

    const wrongDb = fixture({ ...options, database: { ...options.database, query: async () =>
        [{ database_name: 'south_west', authenticated_user: 'root@localhost', server_port: 3306 }] } });
    await assert.rejects(wrongDb.run(), /STAGING_DATABASE_IDENTITY_MISMATCH/);
    assert.equal(wrongDb.calls.length, 0);
    assert.equal(wrongDb.attempt(), undefined);
});

test('production-shaped mock persists encrypted live session and refuses redispatch', async () => {
    const { liveEnv, identity } = require('./fixtures/payableLiveFixture');
    const configuration = liveEnv();
    const f = fixture({
        env: configuration,
        customerDetails: { ...customerDetails, logoUrl: configuration.PAYABLE_LOGO_URL },
        database: { async query(sql) {
            assert.match(sql, /CURRENT_USER/);
            return [[identity], {}];
        } }
    });
    assert.equal((await f.run()).status, 'awaiting_payment');
    assert.equal(f.attempt().provenance, 'live_provider');
    assert.equal(f.attempt().environment, 'live');
    assert.equal(f.attempt().provider_order_id, undefined);
    assert.equal(f.attempt().provider_session_uid, 'session-ref');
    assert.equal(require('../services/gatewaySessionCrypto').decryptIndicator(
        f.attempt().provider_status_indicator, 'payable:live:1:session-ref', configuration), 'indicator');
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].url, 'https://ipgpayment.payable.lk/ipg/pro/direct-api');
    assert.equal(f.payment.payment_status, 'pending');
    await assert.rejects(f.run(), /Existing attempt/);
    assert.equal(f.calls.length, 2);
});

test('production-shaped mock with wrong runtime identity does not reserve or dispatch', async () => {
    const { liveEnv, identity } = require('./fixtures/payableLiveFixture');
    const configuration = liveEnv();
    const f = fixture({
        env: configuration,
        customerDetails: { ...customerDetails, logoUrl: configuration.PAYABLE_LOGO_URL },
        database: { async query() { return [[{ ...identity, database_name: 'wrong' }], {}]; } }
    });
    await assert.rejects(f.run(), /LIVE_DATABASE_IDENTITY_MISMATCH/);
    assert.equal(f.calls.length, 0);
    assert.equal(f.attempt(), undefined);
});

test('Standard live JSDK dispatches once without Business auth and persists encrypted session', async () => {
    const { liveSdkEnv, identity } = require('./fixtures/payableLiveFixture');
    const configuration = liveSdkEnv();
    const f = fixture({
        env: configuration,
        customerDetails: { ...customerDetails, logoUrl: configuration.PAYABLE_LOGO_URL },
        database: { async query(sql) {
            assert.match(sql, /CURRENT_USER/);
            return [[identity], {}];
        } }
    });
    const result = await f.run();
    assert.equal(result.status, 'awaiting_payment');
    assert.equal(result.paymentPage, 'https://ipgpayment.payable.lk/ipg/pro/?uid=session-ref');
    assert.equal(f.attempt().provenance, 'live_provider');
    assert.equal(f.attempt().environment, 'live');
    assert.match(f.attempt().merchant_invoice_ref, /^SW[0-9a-f]{18}$/);
    assert.equal(f.attempt().provider_order_id, undefined);
    assert.equal(f.attempt().provider_session_uid, 'session-ref');
    assert.equal(require('../services/gatewaySessionCrypto').decryptIndicator(
        f.attempt().provider_status_indicator, 'payable:live:1:session-ref', configuration), 'indicator');
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, 'https://ipgpayment.payable.lk/ipg/pro');
    assert.equal(f.calls[0].body.invoiceId, f.attempt().merchant_invoice_ref);
    assert.equal(f.calls[0].body.amount, '10.00');
    assert.equal(f.payment.payment_status, 'pending');
    assert.equal(f.order.payment_status, 'unpaid');
    await assert.rejects(f.run(), /Existing attempt/);
    assert.equal(f.calls.length, 1);
});

test('live JSDK rejects a different database before reserving or dispatching', async () => {
    const { liveSdkEnv, identity } = require('./fixtures/payableLiveFixture');
    const configuration = liveSdkEnv();
    const f = fixture({
        env: configuration,
        customerDetails: { ...customerDetails, logoUrl: configuration.PAYABLE_LOGO_URL },
        database: { async query() { return [[{ ...identity, database_name: 'wrong' }], {}]; } }
    });
    await assert.rejects(f.run(), /LIVE_DATABASE_IDENTITY_MISMATCH/);
    assert.equal(f.calls.length, 0);
    assert.equal(f.attempt(), undefined);
});

test('ambiguous live JSDK outcome blocks a second dispatch', async () => {
    const { liveSdkEnv, identity } = require('./fixtures/payableLiveFixture');
    const configuration = liveSdkEnv();
    const f = fixture({
        env: configuration, invalidResponse: true,
        customerDetails: { ...customerDetails, logoUrl: configuration.PAYABLE_LOGO_URL },
        database: { async query() { return [[identity], {}]; } }
    });
    await assert.rejects(f.run(), { code: 'RECONCILIATION_REQUIRED' });
    assert.equal(f.attempt().status, 'unknown');
    await assert.rejects(f.run(), /Existing attempt/);
    assert.equal(f.calls.length, 1);
});


test('live JSDK persistence diagnostics preserve dispatch hold', async t => {
    const { liveSdkEnv, identity } =
        require('./fixtures/payableLiveFixture');

    const configuration = liveSdkEnv();
    const entries = [];

    t.mock.method(console, 'warn', (...args) => {
        entries.push(args);
    });

    const f = fixture({
        env: configuration,
        failPersistence: true,
        customerDetails: {
            ...customerDetails,
            logoUrl: configuration.PAYABLE_LOGO_URL
        },
        database: {
            async query() {
                return [[identity], {}];
            }
        }
    });

    await assert.rejects(f.run(), {
        code: 'RECONCILIATION_REQUIRED'
    });

    const diagnostics = entries.map(entry => JSON.parse(entry[1]));

    assert.ok(diagnostics.some(
        entry => entry.event === 'SESSION_ACCEPTED'
    ));

    assert.ok(diagnostics.some(
        entry => entry.event === 'ORCHESTRATION_FAILED'
            && entry.stage === 'SESSION_PERSISTENCE'
    ));

    assert.equal(f.attempt().status, 'session_requested');
    assert.equal(f.payment.payment_status, 'pending');

    await assert.rejects(f.run(), /Existing attempt/);
    assert.equal(f.calls.length, 1);
});
