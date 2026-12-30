'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { randomBytes, randomUUID } = require('node:crypto');
const { Sequelize, DataTypes: D } = require('sequelize');

const migration =
    require('../migrations/20261210180000-create-gateway-lifecycle');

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
    orderDescription: 'Integration test order',
    customerFirstName: 'Test',
    customerLastName: 'Customer',
    customerMobilePhone: '123456789',
    customerEmail: 'test@example.org',
    billingAddressStreet: 'Street',
    billingAddressCity: 'City',
    billingAddressCountry: 'LK',
    billingAddressPostcodeZip: '12345'
};

test('gateway orchestration on disposable MySQL', async t => {
    const socketPath = process.env.PG6_TEST_SOCKET;

    assert.match(
        socketPath || '',
        /^\/tmp\/sw-pg6-db\.[a-zA-Z0-9]+\/mysql\.sock$/
    );

    const admin = await mysql.createConnection({
        user: 'root',
        socketPath
    });

    const name = 'pg6_test_' + randomBytes(10).toString('hex');

    t.after(() => admin.end());

    const [[server]] = await admin.query(
        'SELECT @@datadir AS dir, @@skip_networking AS isolated'
    );

    assert.ok(server.isolated);

    assert.equal(
        server.dir.replace(/^\/private/, '').replace(/\/$/, ''),
        socketPath.replace(/mysql\.sock$/, 'data')
    );

    await admin.query('CREATE DATABASE ' + name);

    const db = new Sequelize(name, 'root', '', {
        logging: false,
        dialect: 'mysql',
        dialectOptions: { socketPath }
    });

    t.after(async () => {
        await db.close();

        const cleanup = await mysql.createConnection({
            user: 'root',
            socketPath
        });

        try {
            await cleanup.query('DROP DATABASE ' + name);
        } finally {
            await cleanup.end();
        }
    });

    const key = {
        type: D.BIGINT.UNSIGNED,
        primaryKey: true,
        autoIncrement: true
    };

    const Order = db.define('Order', {
        id: key,
        order_type: D.STRING,
        status: D.STRING,
        payment_status: D.STRING,
        total_amount: D.DECIMAL(15, 2)
    }, {
        tableName: 'orders',
        timestamps: false
    });

    const Payment = db.define('Payment', {
        id: key,
        order_id: D.BIGINT.UNSIGNED,
        payment_method: D.STRING,
        payment_status: D.STRING,
        amount: D.DECIMAL(15, 2)
    }, {
        tableName: 'payments',
        timestamps: false
    });

    await Order.sync();
    await Payment.sync();

    const models = {
        sequelize: db,
        Order,
        Payment
    };

    for (const model of [
        'GatewayPaymentAttempt',
        'GatewayRefund',
        'GatewayWebhookEvent'
    ]) {
        models[model] = require('../models/' + model)(db, D);
    }

    await migration.up(db.getQueryInterface());
    await require('../migrations/20261211120000-add-gateway-attempt-provenance').up(db.getQueryInterface());
    await require('../migrations/20261215130000-add-payable-direct-attempt-provenance').up(db.getQueryInterface());
    await require('../migrations/20261216190000-add-payable-session-persistence').up(db.getQueryInterface());

    const Attempt = models.GatewayPaymentAttempt;

    async function fixture(options = {}) {
        const order = await Order.create({
            order_type: 'online',
            status: 'pending',
            payment_status: 'unpaid',
            total_amount: '10.00',
            ...options.order
        });

        const payment = await Payment.create({
            order_id: order.id,
            payment_method: 'card',
            payment_status: 'pending',
            amount: '10.00',
            ...options.payment
        });

        const calls = [];

        const fetchImpl = async (url, init) => {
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

            assert.equal(
                url,
                origin + '/ipg/sandbox/direct-api'
            );

            // Verify that the reservation was committed
            // before the external session request.
            const reservation = await Attempt.findOne({
                where: { order_id: order.id }
            });

            assert.ok(reservation);
            assert.equal(
                reservation.status,
                'session_requested'
            );

            if (options.networkFailure) {
                throw new Error('Simulated connection loss');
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
        };

        const newService = () =>
            createGatewayOrchestration({
                models,
                env,
                fetchImpl
            });

        const service = newService();

        const run = (instance = service) =>
            instance.createSession({
                paymentId: payment.id,
                customerDetails
            });

        return {
            order,
            payment,
            calls,
            run,
            newService,
            attempt: () => Attempt.findOne({
                where: { order_id: order.id }
            })
        };
    }

    await t.test(
        'Direct session credentials persist securely in MySQL',
        async () => {
            const f = await fixture();
            await f.run();

            const attempt = await f.attempt();

            await attempt.update({
                provenance: 'payable_direct_sandbox',
                status: 'session_requested'
            });

            const { gatewayLifecycle } =
                require('../services/gatewayLifecycleService');

            const { decryptIndicator } =
                require('../services/gatewaySessionCrypto');

            const lifecycle = gatewayLifecycle(models, {
                provider: 'payable',
                environment: 'sandbox'
            });

            const key = {
                PAYABLE_SESSION_ENCRYPTION_KEY: 'ab'.repeat(32)
            };

            const session = {
                uid: 'mysql-fixture-session',
                statusIndicator: 'mysql-fixture-indicator'
            };

            await lifecycle.persistDirectSession(
                attempt.id, session, key
            );

            const stored = await Attempt.unscoped()
                .findByPk(attempt.id);

            assert.equal(stored.status, 'awaiting_payment');
            assert.equal(stored.provider_session_uid, session.uid);

            assert.notEqual(
                stored.provider_status_indicator,
                session.statusIndicator
            );

            assert.equal(
                decryptIndicator(
                    stored.provider_status_indicator,
                    `payable:sandbox:${attempt.id}:${session.uid}`,
                    key
                ),
                session.statusIndicator
            );

            const ciphertext = stored.provider_status_indicator;

            await lifecycle.persistDirectSession(
                attempt.id, session, key
            );

            await stored.reload();

            assert.equal(
                stored.provider_status_indicator,
                ciphertext
            );

            const ordinary = await Attempt.findByPk(attempt.id);

            assert.equal(
                ordinary.toJSON().provider_session_uid,
                undefined
            );

            assert.equal(
                ordinary.toJSON().provider_status_indicator,
                undefined
            );

            await f.order.reload();
            await f.payment.reload();

            assert.equal(f.order.payment_status, 'unpaid');
            assert.equal(f.payment.payment_status, 'pending');
        }
    );

    await t.test(
        'durable reservation precedes provider dispatch',
        async () => {
            const f = await fixture();
            const result = await f.run();
            const a = await f.attempt();

            assert.equal(result.status, 'awaiting_payment');
            assert.equal(a.status, 'awaiting_payment');
            assert.equal(a.provider_order_id, null);

            assert.equal(f.calls.length, 2);
            assert.equal(f.calls[1].body.amount, '10.00');

            assert.equal(
                f.calls[1].body.invoiceId,
                a.merchant_invoice_ref
            );

            await f.order.reload();
            await f.payment.reload();

            assert.equal(f.order.payment_status, 'unpaid');
            assert.equal(f.payment.payment_status, 'pending');
        }
    );

    await t.test(
        'concurrent service instances dispatch only one session',
        async () => {
            const f = await fixture();

            const results = await Promise.allSettled(
                Array.from({ length: 8 }, () =>
                    f.run(f.newService())
                )
            );

            assert.equal(
                results.filter(r => r.status === 'fulfilled').length,
                1
            );

            assert.equal(f.calls.length, 2);

            assert.equal(await Attempt.count({
                where: { order_id: f.order.id }
            }), 1);
        }
    );

    await t.test(
        'network failure persists unknown and blocks restart retry',
        async () => {
            const f = await fixture({
                networkFailure: true
            });

            await assert.rejects(f.run(), {
                code: 'RECONCILIATION_REQUIRED'
            });

            const a = await f.attempt();

            assert.equal(a.status, 'unknown');
            assert.equal(a.error_code, 'NETWORK_ERROR');

            await assert.rejects(
                f.run(f.newService()),
                /Existing attempt/
            );

            assert.equal(f.calls.length, 2);
        }
    );

    await t.test(
        'invalid response preserves reconciliation hold',
        async () => {
            const f = await fixture({
                invalidResponse: true
            });

            await assert.rejects(f.run(), {
                code: 'RECONCILIATION_REQUIRED'
            });

            assert.equal(
                (await f.attempt()).status,
                'unknown'
            );

            await assert.rejects(
                f.run(f.newService()),
                /Existing attempt/
            );

            assert.equal(f.calls.length, 2);
        }
    );

    await t.test(
        'persisted dispatch reservation blocks crash recovery retry',
        async () => {
            const f = await fixture();

            await Attempt.create({
                payment_id: f.payment.id,
                order_id: f.order.id,
                provider: 'payable',
                environment: 'sandbox',
                merchant_invoice_ref: randomUUID(),
                expected_amount: '10.00',
                currency: 'LKR',
                status: 'session_requested'
            });

            await assert.rejects(
                f.run(f.newService()),
                /Existing attempt/
            );

            assert.equal(f.calls.length, 0);

            assert.equal(
                (await f.attempt()).status,
                'session_requested'
            );
        }
    );

    await t.test(
        'terminal attempt cannot silently release order hold',
        async () => {
            const f = await fixture();

            await f.run();

            const a = await f.attempt();
            await a.update({ status: 'expired' });

            await assert.rejects(
                f.run(f.newService()),
                /Existing attempt/
            );

            assert.equal(f.calls.length, 2);
        }
    );

    await t.test(
        'amount mismatch prevents reservation and dispatch',
        async () => {
            const f = await fixture({
                payment: { amount: '9.99' }
            });

            await assert.rejects(f.run(), /amount mismatch/);

            assert.equal(f.calls.length, 0);
            assert.equal(await f.attempt(), null);
        }
    );

    await t.test(
        'multiple payments prevent session dispatch',
        async () => {
            const f = await fixture();

            await Payment.create({
                order_id: f.order.id,
                payment_method: 'card',
                payment_status: 'pending',
                amount: '10.00'
            });

            await assert.rejects(f.run(), /reconciliation/);

            assert.equal(f.calls.length, 0);
            assert.equal(await f.attempt(), null);
        }
    );
});
