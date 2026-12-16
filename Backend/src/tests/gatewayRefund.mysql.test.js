'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { Sequelize, DataTypes: D } = require('sequelize');
const { createHash, randomBytes, randomUUID } = require('node:crypto');

const lifecycleMigration = require(
    '../migrations/20261210180000-create-gateway-lifecycle'
);

const evidenceMigration = require(
    '../migrations/20261210190000-create-gateway-payment-evidence'
);

const { createGatewayPaymentEvidence } = require(
    '../services/gatewayPaymentEvidenceService'
);

const { createGatewaySettlement } = require(
    '../services/gatewaySettlementService'
);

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

function notification(invoice, changes = {}) {
    const data = {
        merchantKey: env.PAYABLE_MERCHANT_KEY,
        payableOrderId: randomUUID(),
        payableTransactionId: randomUUID(),
        payableAmount: '10.00',
        payableCurrency: 'LKR',
        invoiceNo: invoice,
        statusCode: '9001',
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

test('settlement on disposable MySQL', {
    skip: !process.env.PG6_TEST_SOCKET
}, async t => {
    const socketPath = process.env.PG6_TEST_SOCKET;

    assert.match(
        socketPath,
        /^\/tmp\/sw-pg6-db\.[A-Za-z0-9]+\/mysql\.sock$/
    );

    const admin = await mysql.createConnection({
        user: 'root',
        socketPath
    });

    const [[server]] = await admin.query(
        'SELECT @@datadir AS dir, @@skip_networking AS isolated'
    );

    assert.equal(Number(server.isolated), 1);

    assert.equal(
        server.dir.replace(/^\/private/, '').replace(/\/$/, ''),
        socketPath.replace(/mysql\.sock$/, 'data')
    );

    const name = 'pg6_test_' +
        randomBytes(10).toString('hex');

    await admin.query('CREATE DATABASE ' + name);

    const db = new Sequelize(name, 'root', '', {
        dialect: 'mysql',
        dialectOptions: { socketPath },
        logging: false
    });

    t.after(async () => {
        try {
            await db.close();
            await admin.query('DROP DATABASE ' + name);
        } finally {
            await admin.end();
        }
    });

    const id = () => ({
        type: D.BIGINT.UNSIGNED,
        primaryKey: true,
        autoIncrement: true
    });

    const Order = db.define('Order', {
        id: id(),
        invoice_number: D.STRING,
        order_number: D.STRING,
        customer_id: D.BIGINT.UNSIGNED,
        order_type: D.STRING,
        status: D.STRING,
        payment_status: D.STRING,
        total_amount: D.DECIMAL(15, 2)
    }, {
        tableName: 'orders',
        timestamps: false
    });

    const Payment = db.define('Payment', {
        id: id(),
        order_id: D.BIGINT.UNSIGNED,
        payment_reference: D.STRING,
        payment_method: D.STRING,
        payment_status: D.STRING,
        amount: D.DECIMAL(15, 2),
        transaction_reference: D.STRING(150),
        payment_date: D.DATE
    }, {
        tableName: 'payments',
        timestamps: false
    });

    await Order.sync();
    await Payment.sync();

    const q = db.getQueryInterface();

    await lifecycleMigration.up(q);
    await require('../migrations/20261211120000-add-gateway-attempt-provenance').up(q);
    await require('../migrations/20261216190000-add-payable-session-persistence').up(q);
    await evidenceMigration.up(q);

    const reconciliationMigration = require(
        '../migrations/20261210220000-create-gateway-reconciliation'
    );

    await reconciliationMigration.up(q);


    const Attempt = require(
        '../models/GatewayPaymentAttempt'
    )(db, D);

    const Invoice = require('../models/Invoice')(db, D);
    await Invoice.sync();
    const invoiceMigration = require('../migrations/20261211010000-create-gateway-invoice-records');
    await invoiceMigration.up(q);
    await invoiceMigration.down(q);
    await invoiceMigration.up(q);

    const models = {
        Invoice,
        sequelize: db,
        Order,
        Payment,
        GatewayPaymentAttempt: Attempt
    };

    const ingestion = createGatewayPaymentEvidence({
        sequelize: db,
        env
    });

    const settlement = createGatewaySettlement({
        models,
        env
    });

    async function fixture(options = {}) {
        const order = await Order.create({
            invoice_number: randomUUID(), customer_id: null,
            order_type: 'online',
            status: 'pending',
            payment_status: 'unpaid',
            total_amount: '10.00',
            ...options.order
        });

        const invoice = await Invoice.create({
            invoice_number: order.invoice_number, order_id: order.id, invoice_date: new Date(),
            total_amount: order.total_amount, paid_amount: '0.00', balance_amount: order.total_amount
        });
        const payment = await Payment.create({
            order_id: order.id,
            payment_method: 'card',
            payment_status: 'pending',
            amount: '10.00',
            ...options.payment
        });

        const { createGatewayOrchestration } = require('../services/gatewayOrchestrationService');
        let sessionInvoice;
        const origin = env.PAYABLE_BASE_URL;
        const orchestrator = createGatewayOrchestration({ models, env, fetchImpl: async (url, init) => {
            if (url === origin + '/ipg/auth/direct-api') {
                return Response.json({ tokenType: 'Bearer', accessToken: 'fixture', expiresIn: '300' });
            }
            assert.equal(url, origin + '/ipg/sandbox/direct-api');
            const request = JSON.parse(init.body);
            assert.equal(request.amount, '10.00');
            sessionInvoice = request.invoiceId;
            return Response.json({ status: 'PENDING', uid: 'fixture', statusIndicator: 'fixture',
                paymentPage: origin + '/ipg/sandbox/?uid=fixture' });
        } });
        const session = await orchestrator.createSession({ paymentId: payment.id, customerDetails: {
            logoUrl: env.PAYABLE_ORIGIN_DOMAIN + '/logo.png', orderDescription: 'Fixture order',
            customerFirstName: 'Fixture', customerLastName: 'Buyer', customerMobilePhone: '0000000000',
            customerEmail: 'buyer@example.test', billingAddressStreet: 'Fixture', billingAddressCity: 'Fixture',
            billingAddressCountry: 'LK', billingAddressPostcodeZip: '00000'
        } });
        const attempt = await Attempt.findByPk(session.attemptId);
        assert.equal(attempt.merchant_invoice_ref, sessionInvoice);
        assert.equal((await invoice.reload()).status, 'draft');
        const data = notification(sessionInvoice, options.webhook);

        const { digest } = await ingestion.ingest(data);

        return { order, payment, attempt, data, digest, invoice };
    }

    async function evidenceStatus(digest) {
        const [rows] = await db.query(`
            SELECT status
            FROM gateway_payment_evidence
            WHERE event_digest = :digest
        `, {
            replacements: { digest }
        });

        return rows[0].status;
    }

    async function unchanged(f) {
        await f.order.reload();
        await f.payment.reload();
        await f.attempt.reload();

        assert.equal(f.order.payment_status, 'unpaid');
        assert.notEqual(f.payment.payment_status, 'paid');
        assert.notEqual(f.attempt.status, 'confirmed');

        assert.equal(
            await evidenceStatus(f.digest),
            'needs_reconciliation'
        );
    }

    const refundMigration = require(
        '../migrations/20261210200000-create-gateway-refund-evidence'
    );

    const { createGatewayRefund } = require(
        '../services/gatewayRefundService'
    );

    const { createGatewayRefundSettlement } = require(
        '../services/gatewayRefundSettlementService'
    );

    const Refund = require('../models/GatewayRefund')(db, D);

    await refundMigration.up(q);
    await require('../migrations/20261215110000-create-gateway-refund-requests').up(q);

    const refundModels = {
        ...models,
        GatewayRefund: Refund
    };

    const refunds = createGatewayRefund({
        models: refundModels,
        env
    });

    async function paidFixture() {
        const f = await fixture();

        const result = await settlement.settle(f.digest);

        assert.equal(result.status, 'settled');

        await f.order.reload();
        await f.payment.reload();
        await f.attempt.reload();

        return f;
    }

    async function reserve(f, amount, ref = randomUUID()) {
        return refunds.reserve({
            attemptId: f.attempt.id,
            refundRef: ref,
            amount
        });
    }

    function refundNotification(f) {
        const data = {
            orderId: f.attempt.provider_order_id,
            refundTransactionId: randomUUID()
        };

        data.checkValue = sha512([
            data.orderId,
            data.refundTransactionId,
            sha512(env.PAYABLE_BUSINESS_TOKEN)
        ].join('|'));

        return data;
    }

    async function refundFixture(amount = '4.00') {
        const f = await paidFixture();
        const reservation = await reserve(f, amount);
        const data = refundNotification(f);

        const evidence = await refunds.ingest(data);

        const outcome = {
            source: 'synthetic_test',
            status: 'completed',
            currency: 'LKR',
            amount,
            refundRef: reservation.refundRef,
            orderId: data.orderId,
            refundTransactionId: data.refundTransactionId
        };

        return {
            ...f,
            reservation,
            refundData: data,
            refundDigest: evidence.digest,
            outcome
        };
    }

    function refundSettlement(outcome) {
        return createGatewayRefundSettlement({
            models: refundModels,
            env,
            verifySyntheticOutcome: async () => outcome
        });
    }

    function settleRefund(f, outcome = f.outcome) {
        return refundSettlement(outcome).settle({
            attemptId: f.attempt.id,
            refundRef: f.reservation.refundRef,
            digest: f.refundDigest
        });
    }

    async function refundRow(f) {
        return Refund.findByPk(f.reservation.refundId);
    }

    async function refundEvidence(digest) {
        const [rows] = await db.query(`
            SELECT *
            FROM gateway_refund_evidence
            WHERE event_digest = :digest
        `, {
            replacements: { digest }
        });

        return rows[0];
    }

    async function unchangedRefund(f) {
        await f.payment.reload();
        await f.order.reload();

        assert.equal(f.payment.payment_status, 'paid');
        assert.equal(f.order.payment_status, 'paid');

        assert.equal(
            (await refundRow(f)).status,
            'pending'
        );

        assert.equal(
            (await refundEvidence(f.refundDigest)).status,
            'needs_reconciliation'
        );
    }

    await t.test('refund migration is repeatable', async () => {
        await refundMigration.up(q);
    });

    await t.test('refund operations listing and balances', async () => {
        const f = await refundFixture();
        await settleRefund(f);

        const operations = require(
            '../services/gatewayOperationsService'
        ).createGatewayOperations({
            models: refundModels,
            env
        });

        const reference = f.reservation.refundRef;

        const result = await operations.list('refunds', {
            reference,
            refundStatus: 'completed'
        });

        assert.equal(result.rows.length, 1);

        const row = result.rows[0];

        assert.equal(row.refundReference, reference);
        assert.equal(row.refundStatus, 'completed');
        assert.equal(Number(row.originalAmount), 10);
        assert.equal(
            Number(row.completedAmount),
            Number(f.outcome.amount)
        );
        assert.equal(Number(row.reservedAmount), 0);
        assert.equal(
            Number(row.remainingAmount),
            10 - Number(f.outcome.amount)
        );

        const excluded = await operations.list('refunds', {
            reference,
            refundStatus: 'pending'
        });

        assert.equal(excluded.rows.length, 0);

        const pendingFixture = await paidFixture();
        const pending = await reserve(pendingFixture, '4.00');

        const pendingResult = await operations.list('refunds', {
            reference: pending.refundRef,
            refundStatus: 'pending'
        });

        assert.equal(pendingResult.rows.length, 1);
        assert.equal(Number(pendingResult.rows[0].reservedAmount), 4);
        assert.equal(Number(pendingResult.rows[0].completedAmount), 0);
        assert.equal(Number(pendingResult.rows[0].remainingAmount), 6);

        await assert.rejects(
            operations.list('refunds', {
                refundStatus: 'invalid'
            }),
            /INVALID_FILTER/
        );

        const paginated = await operations.list('refunds', {
            limit: '1'
        });

        assert.equal(paginated.rows.length, 1);
        assert.equal(paginated.hasMore, true);
    });

    await t.test('refund listing suppresses inconsistent balances', async (subtest) => {
        const operations = require(
            '../services/gatewayOperationsService'
        ).createGatewayOperations({
            models: refundModels,
            env
        });

        async function readBalance(reservation) {
            const result = await operations.list('refunds', {
                reference: reservation.refundRef
            });

            assert.equal(result.rows.length, 1);
            return result.rows[0];
        }

        await subtest.test('unknown refunds remain reserved', async () => {
            const f = await paidFixture();
            const r = await reserve(f, '4.00');

            await Refund.update(
                { status: 'unknown' },
                { where: { id: r.refundId } }
            );

            const row = await readBalance(r);

            assert.equal(row.refundStatus, 'unknown');
            assert.equal(Number(row.reservedAmount), 4);
            assert.equal(Number(row.completedAmount), 0);
            assert.notEqual(row.remainingAmount, null);
            assert.equal(Number(row.remainingAmount), 6);
        });

        await subtest.test('excess refunds suppress remaining balance', async () => {
            const f = await paidFixture();
            const r = await reserve(f, '4.00');

            await Refund.update(
                { amount: '11.00' },
                { where: { id: r.refundId } }
            );

            const row = await readBalance(r);

            assert.equal(row.remainingAmount, null);
        });

        await subtest.test('inconsistent payment status suppresses balance', async () => {
            const f = await refundFixture();
            await settleRefund(f);

            await f.payment.reload();
            await f.order.reload();

            assert.equal(
                f.payment.payment_status,
                'partially_refunded'
            );
            assert.equal(
                f.order.payment_status,
                'partially_refunded'
            );

            await f.payment.update({ payment_status: 'paid' });
            await f.order.update({ payment_status: 'paid' });

            await f.payment.reload();
            await f.order.reload();

            assert.equal(f.payment.payment_status, 'paid');
            assert.equal(f.order.payment_status, 'paid');

            assert.equal(
                (await refundRow(f)).status,
                'completed'
            );

            const row = await readBalance(f.reservation);

            assert.equal(row.remainingAmount, null);
        });

        await subtest.test('missing completed refund reference suppresses balance', async () => {
            const f = await refundFixture();
            await settleRefund(f);

            await Refund.update(
                { provider_refund_transaction_id: null },
                { where: { id: f.reservation.refundId } }
            );

            const row = await readBalance(f.reservation);

            assert.equal(row.remainingAmount, null);
        });

        await subtest.test('multiple attempts suppress remaining balance', async () => {
            const f = await paidFixture();
            const r = await reserve(f, '4.00');

            const before = await readBalance(r);

            assert.notEqual(before.remainingAmount, null);
            assert.equal(Number(before.remainingAmount), 6);

            await Attempt.create({
                payment_id: f.payment.id,
                order_id: f.order.id,
                provider: f.attempt.provider,
                environment: f.attempt.environment,
                merchant_invoice_ref: randomUUID(),
                expected_amount: '10.00',
                currency: 'LKR',
                status: 'failed'
            });

            const count = await Attempt.count({
                where: { payment_id: f.payment.id }
            });

            assert.equal(count, 2);

            const row = await readBalance(r);

            assert.equal(row.remainingAmount, null);
            assert.equal(Number(row.reservedAmount), 4);
        });

        await subtest.test('cross-environment refund is rejected', async () => {
            const f = await paidFixture();
            const r = await reserve(f, '4.00');

            assert.equal(f.attempt.environment, 'sandbox');

            const foreignRef = randomUUID();

            await assert.rejects(
                Refund.create({
                    attempt_id: f.attempt.id,
                    provider: f.attempt.provider,
                    environment: 'live',
                    refund_ref: foreignRef,
                    amount: '2.00',
                    status: 'pending'
                }),
                error => error.name ===
                    'SequelizeForeignKeyConstraintError'
            );

            assert.equal(
                await Refund.count({
                    where: { refund_ref: foreignRef }
                }),
                0
            );

            const row = await readBalance(r);

            assert.notEqual(row.remainingAmount, null);
            assert.equal(Number(row.remainingAmount), 6);
            assert.equal(Number(row.reservedAmount), 4);
        });

        await subtest.test('full verified refund has zero remaining balance', async () => {
            const f = await refundFixture('10.00');
            await settleRefund(f);

            const row = await readBalance(f.reservation);

            assert.equal(row.refundStatus, 'completed');
            assert.equal(Number(row.completedAmount), 10);
            assert.equal(Number(row.reservedAmount), 0);
            assert.notEqual(row.remainingAmount, null);
            assert.equal(Number(row.remainingAmount), 0);
        });
    });

    await t.test('verified financial reporting', async (subtest) => {
        const { getVerifiedCollections } = require(
            '../services/gatewayFinancialReportService'
        );

        let day = 0;

        async function reportFor(f) {
            day += 1;

            const date = new Date(Date.UTC(2020, 0, day));
            const start = date.toISOString().slice(0, 10);

            date.setUTCDate(date.getUTCDate() + 1);
            const end = date.toISOString().slice(0, 10);

            await f.payment.reload();
            await f.payment.update({
                payment_date: new Date(start + 'T12:00:00Z')
            });

            return getVerifiedCollections({
                sequelize: db,
                scope: 'synthetic',
                range: {
                    start: start + ' 00:00:00',
                    endExclusive: end + ' 00:00:00'
                }
            });
        }

        function check(report, gross, completed, reserved, net,
                       verified = 1, reconciliation = 0) {
            assert.equal(report.verifiedPaymentCount, verified);
            assert.equal(report.reconciliationCount, reconciliation);

            for (const [key, expected] of Object.entries({
                grossCollectedAmount: gross,
                completedRefundAmount: completed,
                reservedRefundAmount: reserved,
                netCollectedAmount: net
            })) {
                assert.notEqual(report[key], null);
                assert.equal(Number(report[key]), expected, key);
            }
        }

        await subtest.test('invalid reporting scopes are rejected', async () => {
            for (const scope of [undefined, null, '', 'all', 'production']) {
                await assert.rejects(
                    () => getVerifiedCollections({
                        sequelize: db,
                        scope,
                        range: {
                            start: '2010-01-01 00:00:00',
                            endExclusive: '2010-01-02 00:00:00'
                        }
                    }),
                    /INVALID_FINANCIAL_REPORT_SCOPE/
                );
            }
        });

        await subtest.test('synthetic collections never enter genuine scopes', async () => {
            const f = await paidFixture();

            await f.payment.reload();
            await f.payment.update({
                payment_date: new Date('2018-01-01T12:00:00Z')
            });

            const range = {
                start: '2018-01-01 00:00:00',
                endExclusive: '2018-01-02 00:00:00'
            };

            for (const scope of ['synthetic', 'sandbox', 'live']) {
                const report = await getVerifiedCollections({
                    sequelize: db,
                    scope,
                    range
                });

                assert.equal(report.reportingScope, scope);

                if (scope === 'synthetic') {
                    check(report, 10, 0, 0, 10);
                } else {
                    check(report, 0, 0, 0, 0, 0, 0);
                }
            }
        });

        await subtest.test('legacy provenance is excluded from all scopes', async () => {
            const f = await paidFixture();

            await f.payment.reload();
            await f.payment.update({
                payment_date: new Date('2018-02-01T12:00:00Z')
            });

            await f.attempt.reload();
            await f.attempt.update({
                provenance: 'legacy_unknown'
            });

            for (const scope of ['synthetic', 'sandbox', 'live']) {
                const report = await getVerifiedCollections({
                    sequelize: db,
                    scope,
                    range: {
                        start: '2018-02-01 00:00:00',
                        endExclusive: '2018-02-02 00:00:00'
                    }
                });

                check(report, 0, 0, 0, 0, 0, 0);
            }
        });

        await subtest.test('a scoped attempt behind an earlier legacy attempt is counted as inconsistent', async () => {
            const f = await paidFixture();
            await f.attempt.update({ provenance: 'legacy_unknown' });
            await Attempt.create({
                payment_id: f.payment.id, order_id: f.order.id, provider: 'payable', environment: 'sandbox',
                provenance: 'synthetic_test', merchant_invoice_ref: randomUUID(), expected_amount: '10.00',
                currency: 'LKR', status: 'failed'
            });
            check(await reportFor(f), 0, 0, 0, 0, 0, 1);
        });

        await subtest.test('SDK sandbox and live scopes count their own eligible records only', async () => {
            for (const [environment, provenance] of [['sandbox', 'payable_sdk_sandbox'], ['live', 'live_provider']]) {
                const f = await paidFixture();
                await f.attempt.update({ environment, provenance });

                if (environment === 'live') {
                    // Create correctly signed live-shaped evidence
                    // using disposable test credentials.
                    const liveData = notification(
                        f.attempt.merchant_invoice_ref,
                        { ...f.data, statusCode: '1' }
                    );

                    const evidence = await ingestion.ingest(liveData);

                    await db.query(
                        "UPDATE gateway_payment_evidence SET environment='live', status='settled' WHERE event_digest=? AND environment='sandbox'",
                        { replacements: [evidence.digest] }
                    );
                }

                await f.payment.update({ payment_date: new Date('2018-04-01T12:00:00Z') });
            }
            const range = { start: '2018-04-01 00:00:00', endExclusive: '2018-04-02 00:00:00' };
            for (const scope of ['synthetic', 'sandbox', 'live']) {
                const report = await getVerifiedCollections({ sequelize: db, scope, range });
                if (scope === 'synthetic') check(report, 0, 0, 0, 0, 0, 0);
                else check(report, 10, 0, 0, 10);
            }
        });

        await subtest.test('failed and cancelled refunds do not reserve or deduct amounts', async () => {
            const f = await paidFixture();
            for (const status of ['failed', 'cancelled']) {
                const refund = await reserve(f, '4.00');
                await Refund.update({ status }, { where: { id: refund.refundId } });
            }
            check(await reportFor(f), 10, 0, 0, 10);
        });

        await subtest.test('reporting period uses inclusive start and exclusive end', async () => {
            const f = await paidFixture();

            await db.query(
                'UPDATE payments SET payment_date = ? WHERE id = ?',
                {
                    replacements: [
                        '2018-03-01 00:00:00',
                        f.payment.id
                    ]
                }
            );

            const range = {
                start: '2018-03-01 00:00:00',
                endExclusive: '2018-03-02 00:00:00'
            };

            const report = () => getVerifiedCollections({
                sequelize: db,
                scope: 'synthetic',
                range
            });

            check(await report(), 10, 0, 0, 10);

            await db.query(
                'UPDATE payments SET payment_date = ? WHERE id = ?',
                {
                    replacements: [
                        '2018-03-02 00:00:00',
                        f.payment.id
                    ]
                }
            );

            check(await report(), 0, 0, 0, 0, 0, 0);
        });

        await subtest.test('empty reporting period', async () => {
            const report = await getVerifiedCollections({
                sequelize: db,
                scope: 'synthetic',
                range: {
                    start: '2010-01-01 00:00:00',
                    endExclusive: '2010-01-02 00:00:00'
                }
            });

            check(report, 0, 0, 0, 0, 0, 0);
        });

        await subtest.test('confirmed payment without refunds', async () => {
            const f = await paidFixture();

            check(await reportFor(f), 10, 0, 0, 10);
        });

        await subtest.test('later conflicting evidence does not reverse an internally consistent settlement', async () => {
            const f = await paidFixture();
            const conflicting = notification(f.attempt.merchant_invoice_ref, {
                ...f.data, payableAmount: '11.00'
            });
            const { digest } = await ingestion.ingest(conflicting);
            assert.equal((await settlement.settle(digest)).reason, 'AMOUNT_MISMATCH');
            assert.equal(await evidenceStatus(digest), 'needs_reconciliation');
            check(await reportFor(f), 10, 0, 0, 10);
        });

        await subtest.test('pending refund does not reduce net collections', async () => {
            const f = await paidFixture();

            await reserve(f, '4.00');

            check(await reportFor(f), 10, 0, 4, 10);
        });

        await subtest.test('unknown refund remains reserved', async () => {
            const f = await paidFixture();
            const r = await reserve(f, '4.00');

            await Refund.update(
                { status: 'unknown' },
                { where: { id: r.refundId } }
            );

            check(await reportFor(f), 10, 0, 4, 10);
        });

        await subtest.test('completed partial refund reduces net collections', async () => {
            const f = await refundFixture('4.00');

            await settleRefund(f);

            assert.equal((await refundRow(f)).status, 'completed');

            check(await reportFor(f), 10, 4, 0, 6);
        });

        await subtest.test('completed full refund preserves gross collections', async () => {
            const f = await refundFixture('10.00');

            await settleRefund(f);

            assert.equal((await refundRow(f)).status, 'completed');

            check(await reportFor(f), 10, 10, 0, 0);
        });

        await subtest.test('missing invoice adjustment excludes inconsistent payment', async () => {
            const f = await refundFixture('4.00');

            await settleRefund(f);

            assert.equal((await refundRow(f)).status, 'completed');

            await db.query(
                'DELETE FROM gateway_invoice_refund_adjustments WHERE refund_id=?',
                { replacements: [f.reservation.refundId] }
            );

            check(await reportFor(f), 0, 0, 0, 0, 0, 1);
        });
    });

    await t.test('full refund reservation on MySQL', async () => {
        const f = await paidFixture();
        const r = await reserve(f, '10.00');

        assert.equal(r.status, 'pending');
        assert.equal(r.dispatchEnabled, false);

        await assert.rejects(
            reserve(f, '0.01'),
            /available balance/
        );
    });

    await t.test('concurrent refund reservations respect balance', async () => {
        const f = await paidFixture();

        const results = await Promise.allSettled(
            Array.from({ length: 8 }, () =>
                reserve(f, '6.00')
            )
        );

        assert.equal(
            results.filter(r => r.status === 'fulfilled').length,
            1
        );
    });

    await t.test('concurrent identical refund references are idempotent', async () => {
        const f = await paidFixture();
        const ref = randomUUID();

        const results = await Promise.all(
            Array.from({ length: 8 }, () =>
                reserve(f, '2.00', ref)
            )
        );

        assert.equal(
            new Set(results.map(r => r.refundId)).size,
            1
        );

        assert.equal(
            results.filter(r => !r.alreadyReserved).length,
            1
        );
    });

    await t.test('concurrent refund notifications are deduplicated', async () => {
        const f = await paidFixture();
        const data = refundNotification(f);

        const results = await Promise.all(
            Array.from({ length: 8 }, () =>
                refunds.ingest(data)
            )
        );

        assert.equal(
            new Set(results.map(r => r.digest)).size,
            1
        );

        const [rows] = await db.query(`
            SELECT COUNT(*) AS total
            FROM gateway_refund_evidence
            WHERE event_digest = :digest
        `, {
            replacements: {
                digest: results[0].digest
            }
        });

        assert.equal(Number(rows[0].total), 1);
    });

    await t.test('refund webhook alone does not settle', async () => {
        const f = await refundFixture();

        await unchangedRefund(f);
    });

    await t.test('partial refund settles atomically', async () => {
        const f = await refundFixture();

        const result = await settleRefund(f);

        assert.equal(result.status, 'completed');
        assert.equal(
            result.paymentStatus,
            'partially_refunded'
        );

        await f.payment.reload();
        await f.order.reload();
        await f.attempt.reload();

        assert.equal(
            f.payment.payment_status,
            'partially_refunded'
        );

        assert.equal(
            f.order.payment_status,
            'partially_refunded'
        );

        assert.equal(f.order.status, 'pending');
        assert.equal(f.attempt.status, 'confirmed');

        assert.equal(
            (await refundRow(f)).status,
            'completed'
        );

        assert.equal(
            (await refundEvidence(f.refundDigest)).status,
            'reviewed'
        );
    });

    await t.test('full refund updates both financial statuses', async () => {
        const f = await refundFixture('10.00');

        const result = await settleRefund(f);

        assert.equal(result.paymentStatus, 'refunded');
        await f.invoice.reload();
        assert.equal(f.invoice.status, 'refunded');
        assert.equal(f.invoice.paid_amount, '10.00');
        assert.equal(f.invoice.balance_amount, '0.00');
        await settleRefund(f);
        const [ledger] = await db.query('SELECT amount FROM gateway_invoice_refund_adjustments WHERE invoice_id=?', {
            replacements: [f.invoice.id]
        });
        assert.deepEqual(ledger, [{ amount: '10.00' }]);

        await f.payment.reload();
        await f.order.reload();

        assert.equal(f.payment.payment_status, 'refunded');
        assert.equal(f.order.payment_status, 'refunded');
    });

    await t.test('concurrent settlement is idempotent', async () => {
        const f = await refundFixture();

        const results = await Promise.all(
            Array.from({ length: 8 }, () =>
                settleRefund(f)
            )
        );

        assert.ok(
            results.every(r => r.status === 'completed')
        );

        assert.equal(
            results.filter(r => !r.alreadySettled).length,
            1
        );
    });

    await t.test('unverified refund cannot settle', async () => {
        const f = await refundFixture();

        const result = await settleRefund(f, null);

        assert.equal(
            result.reason,
            'UNVERIFIED_REFUND_OUTCOME'
        );

        await unchangedRefund(f);
    });

    await t.test('independent amount mismatch cannot settle', async () => {
        const f = await refundFixture();

        const result = await settleRefund(f, {
            ...f.outcome,
            amount: '5.00'
        });

        assert.equal(
            result.reason,
            'REFUND_OUTCOME_MISMATCH'
        );

        await unchangedRefund(f);
    });

    await t.test('tampered evidence cannot settle', async () => {
        const f = await refundFixture();

        await db.query(`
            UPDATE gateway_refund_evidence
            SET signed_check_value = :signature
            WHERE event_digest = :digest
        `, {
            replacements: {
                signature: 'A'.repeat(128),
                digest: f.refundDigest
            }
        });

        const result = await settleRefund(f);

        assert.equal(
            result.reason,
            'INVALID_REFUND_EVIDENCE'
        );

        await unchangedRefund(f);
    });

    await t.test('late refund success requires reconciliation', async () => {
        const f = await refundFixture();

        const row = await refundRow(f);

        await row.update({ status: 'cancelled' });

        const result = await settleRefund(f);

        assert.equal(result.reason, 'LATE_REFUND_SUCCESS');

        await f.payment.reload();

        assert.equal(f.payment.payment_status, 'paid');
    });

    await t.test('refund settlement rollback is atomic', async () => {
        const f = await refundFixture();

        await db.query(`
            CREATE TRIGGER reject_refund_settlement
            BEFORE UPDATE ON gateway_refund_evidence
            FOR EACH ROW
            SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Synthetic refund failure'
        `);

        try {
            await assert.rejects(
                settleRefund(f),
                /Synthetic refund failure/
            );

            await unchangedRefund(f);
            const [ledger] = await db.query('SELECT refund_id FROM gateway_invoice_refund_adjustments WHERE invoice_id=?', {
                replacements: [f.invoice.id]
            });
            assert.equal(ledger.length, 0);
        } finally {
            await db.query(
                'DROP TRIGGER reject_refund_settlement'
            );
        }

        const recovered = await settleRefund(f);

        assert.equal(recovered.status, 'completed');
    });

    await t.test('successive partial refunds reach full refund', async () => {
        const f = await refundFixture('4.00');

        await settleRefund(f);

        const reservation = await reserve(f, '6.00');
        const data = refundNotification(f);
        const evidence = await refunds.ingest(data);

        const next = {
            ...f,
            reservation,
            refundDigest: evidence.digest,
            outcome: {
                ...f.outcome,
                amount: '6.00',
                refundRef: reservation.refundRef,
                refundTransactionId: data.refundTransactionId
            }
        };

        const result = await settleRefund(next);

        assert.equal(result.paymentStatus, 'refunded');

        await assert.rejects(
            reserve(f, '0.01'),
            /available balance/
        );
    });

    await t.test('non-disposable refund settlement is rejected', async () => {
        const unsafe = createGatewayRefundSettlement({
            models: {
                ...refundModels,
                sequelize: { options: {} }
            },
            env,
            verifySyntheticOutcome: async () => null
        });

        await assert.rejects(
            unsafe.settle({
                attemptId: '1',
                refundRef: 'refund-1',
                digest: 'a'.repeat(64)
            }),
            /Disposable database required/
        );
    });


    await t.test(
        'unverified refund outcome is durably recorded',
        async () => {
            const f = await refundFixture();

            for (let i = 0; i < 3; i++) {
                const result = await settleRefund(f, {
                    ...f.outcome,
                    source: 'unverified'
                });

                assert.equal(
                    result.reason,
                    'UNVERIFIED_REFUND_OUTCOME'
                );
            }

            const [rows] = await db.query(`
                SELECT *
                FROM gateway_reconciliation
                WHERE evidence_kind = 'refund'
                  AND event_digest = :digest
            `, {
                replacements: {
                    digest: f.refundDigest
                }
            });

            assert.equal(rows.length, 1);

            assert.equal(
                rows[0].reason_code,
                'UNVERIFIED_REFUND_OUTCOME'
            );

            await unchangedRefund(f);
        }
    );

    await t.test(
        'distinct refund discrepancies are preserved',
        async () => {
            const f = await refundFixture();

            await settleRefund(f, {
                ...f.outcome,
                source: 'unverified'
            });

            await settleRefund(f, {
                ...f.outcome,
                amount: '0.00'
            });

            const [rows] = await db.query(`
                SELECT reason_code
                FROM gateway_reconciliation
                WHERE evidence_kind = 'refund'
                  AND event_digest = :digest
                ORDER BY reason_code
            `, {
                replacements: {
                    digest: f.refundDigest
                }
            });

            assert.deepEqual(
                rows.map(row => row.reason_code),
                [
                    'INVALID_REFUND_AMOUNT',
                    'UNVERIFIED_REFUND_OUTCOME'
                ]
            );

            await unchangedRefund(f);
        }
    );

    await t.test(
        'late refund success remains under reconciliation',
        async () => {
            const f = await refundFixture();

            const row = await refundRow(f);

            await row.update({
                status: 'cancelled'
            });

            const result = await settleRefund(f);

            assert.equal(
                result.reason,
                'LATE_REFUND_SUCCESS'
            );

            const [rows] = await db.query(`
                SELECT reason_code
                FROM gateway_reconciliation
                WHERE evidence_kind = 'refund'
                  AND event_digest = :digest
            `, {
                replacements: {
                    digest: f.refundDigest
                }
            });

            assert.equal(rows.length, 1);

            assert.equal(
                rows[0].reason_code,
                'LATE_REFUND_SUCCESS'
            );

            await f.payment.reload();
            await f.order.reload();

            assert.equal(
                f.payment.payment_status,
                'paid'
            );

            assert.equal(
                f.order.payment_status,
                'paid'
            );
        }
    );

    await t.test(
        'successful refund retains historical discrepancies',
        async () => {
            const f = await refundFixture();

            await settleRefund(f, {
                ...f.outcome,
                source: 'unverified'
            });

            const result = await settleRefund(f);

            assert.equal(result.status, 'completed');

            const [rows] = await db.query(`
                SELECT reason_code
                FROM gateway_reconciliation
                WHERE evidence_kind = 'refund'
                  AND event_digest = :digest
            `, {
                replacements: {
                    digest: f.refundDigest
                }
            });

            assert.equal(rows.length, 1);

            assert.equal(
                rows[0].reason_code,
                'UNVERIFIED_REFUND_OUTCOME'
            );
        }
    );


    await t.test(
        'financial guard rejects cross-order payment association',
        async () => {
            const first = await fixture();
            const second = await fixture();

            // The current schema has separate order and payment
            // foreign keys. Deliberately construct an inconsistent
            // association inside this disposable database.
            await second.attempt.update({
                order_id: first.order.id
            });

            const { createGatewayFinancialGuard } = require(
                '../services/gatewayFinancialGuard'
            );

            const guard = createGatewayFinancialGuard({
                models: refundModels
            });

            await db.transaction(async transaction => {
                const order = await Order.findByPk(
                    second.order.id,
                    {
                        transaction,
                        lock: transaction.LOCK.UPDATE
                    }
                );

                const result = await guard.inspect({
                    order,
                    operation: 'cancel',
                    transaction
                });

                assert.equal(result.allowed, false);
            });
        }
    );

    await t.test(
        'refund transaction uniqueness rolls back financial changes',
        async () => {
            const first = await refundFixture();

            assert.equal(
                (await settleRefund(first)).status,
                'completed'
            );

            const second = await refundFixture();

            const { runSettlementWithConflictRecovery } = require(
                '../services/gatewaySettlementConflict'
            );

            const { createGatewayReconciliation } = require(
                '../services/gatewayReconciliationService'
            );

            const journal = createGatewayReconciliation({
                sequelize: db,
                enabled: true
            });

            const [completed] = await Refund.findAll({
                where: {
                    attempt_id: first.attempt.id,
                    status: 'completed'
                }
            });

            assert.ok(
                completed.provider_refund_transaction_id
            );

            const [pending] = await Refund.findAll({
                where: {
                    attempt_id: second.attempt.id,
                    status: 'pending'
                }
            });

            assert.ok(pending);

            const result = await runSettlementWithConflictRecovery({
                kind: 'refund',
                digest: second.refundDigest,
                sequelize: db,

                async execute(transaction) {
                    await second.order.update({
                        payment_status: 'refunded'
                    }, { transaction });

                    await second.payment.update({
                        payment_status: 'refunded'
                    }, { transaction });

                    await pending.update({
                        provider_refund_transaction_id:
                            completed.provider_refund_transaction_id,
                        status: 'completed'
                    }, { transaction });

                    assert.fail(
                        'Duplicate refund unexpectedly accepted'
                    );
                },

                async persistReconciliation(
                    digest,
                    decision,
                    transaction
                ) {
                    await journal.record({
                        kind: 'refund',
                        digest,
                        reason: decision.reason,
                        transaction
                    });

                    return decision;
                }
            });

            assert.equal(
                result.status,
                'needs_reconciliation'
            );

            assert.equal(
                result.reason,
                'DUPLICATE_PROVIDER_REFUND_REFERENCE'
            );

            await second.order.reload();
            await second.payment.reload();
            await pending.reload();

            assert.equal(
                second.order.payment_status,
                'paid'
            );

            assert.equal(
                second.payment.payment_status,
                'paid'
            );

            assert.equal(pending.status, 'pending');

            assert.equal(
                pending.provider_refund_transaction_id,
                null
            );

            const [rows] = await db.query(`
                SELECT reason_code
                FROM gateway_reconciliation
                WHERE evidence_kind = 'refund'
                  AND event_digest = :digest
            `, {
                replacements: {
                    digest: second.refundDigest
                }
            });

            assert.deepEqual(
                rows.map(row => row.reason_code),
                ['DUPLICATE_PROVIDER_REFUND_REFERENCE']
            );
        }
    );

    await t.test('refund migration supports rollback', async () => {
        await refundMigration.down(q);
        await refundMigration.up(q);

        const [rows] = await db.query(
            'SELECT COUNT(*) AS total FROM gateway_refund_evidence'
        );

        assert.equal(Number(rows[0].total), 0);
    });
});
