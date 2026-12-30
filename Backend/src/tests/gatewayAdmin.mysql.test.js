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

test('admin overview on disposable MySQL', {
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

    const Attempt = require(
        '../models/GatewayPaymentAttempt'
    )(db, D);

    const models = {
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

        const attempt = await Attempt.create({
            provider: 'payable',
            environment: 'sandbox',
            payment_id: payment.id,
            order_id: order.id,
            merchant_invoice_ref: randomUUID(),
            expected_amount: '10.00',
            currency: 'LKR',
            status: 'awaiting_payment',
            ...options.attempt
        });

        const data = notification(
            attempt.merchant_invoice_ref,
            options.webhook
        );

        const { digest } = await ingestion.ingest(data);

        return { order, payment, attempt, data, digest };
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

    await refundMigration.up(q);
    await require('../migrations/20261210220000-create-gateway-reconciliation').up(q);

    const Refund = require(
        '../models/GatewayRefund'
    )(db, D);

    const { createGatewayAdmin } = require(
        '../services/gatewayAdminService'
    );

    const review = createGatewayAdmin({
        models: {
            ...models,
            GatewayRefund: Refund
        }
    });

    await t.test('empty evidence queue', async () => {
        const result = await review.getReconciliationQueue();

        assert.equal(result.readOnly, true);
        assert.equal(result.payments.length, 0);
        assert.equal(result.refunds.length, 0);
    });

    await t.test('unknown invoice evidence remains visible', async () => {
        const invoice = randomUUID();

        await ingestion.ingest(notification(invoice));

        const result = await review.getReconciliationQueue();

        assert.equal(result.payments.length, 1);
        assert.equal(
            result.payments[0].merchant_invoice_ref,
            invoice
        );

        assert.equal(
            Object.hasOwn(
                result.payments[0],
                'signed_check_value'
            ),
            false
        );

        assert.equal(
            Object.hasOwn(
                result.payments[0],
                'signed_merchant_key'
            ),
            false
        );
    });

    await t.test('sandbox evidence excluded from live queue', async () => {
        const result = await review.getReconciliationQueue({
            environment: 'live'
        });

        assert.equal(result.payments.length, 0);
    });

    await t.test('refund evidence is readable without signed secret', async () => {
        const digest = createHash('sha256')
            .update(randomUUID())
            .digest('hex');

        await db.query(`
            INSERT INTO gateway_refund_evidence
            (
                provider, environment, event_digest,
                provider_order_id,
                provider_refund_transaction_id,
                signed_check_value
            )
            VALUES (
                'payable', 'sandbox', :digest,
                'test-order', 'test-refund', :signature
            )
        `, {
            replacements: {
                digest,
                signature: 'A'.repeat(128)
            }
        });

        const result = await review.getReconciliationQueue();

        assert.equal(result.refunds.length, 1);

        assert.equal(
            result.refunds[0].provider_refund_transaction_id,
            'test-refund'
        );

        assert.equal(
            Object.hasOwn(
                result.refunds[0],
                'signed_check_value'
            ),
            false
        );
    });

    await t.test('COD overview has no refund balance', async () => {
        const order = await Order.create({
            order_type: 'online',
            status: 'pending',
            payment_status: 'unpaid',
            total_amount: '10.00'
        });

        const payment = await Payment.create({
            order_id: order.id,
            payment_method: 'cash',
            payment_status: 'unpaid',
            amount: '10.00'
        });

        const result = await review.getPaymentOverview(
            String(payment.id)
        );

        assert.equal(result.gatewayStatus, 'not_applicable');
        assert.equal(result.refundBalance, null);
    });

    await t.test('confirmed card overview uses exact balance', async () => {
        const order = await Order.create({
            order_type: 'online',
            status: 'pending',
            payment_status: 'paid',
            total_amount: '10.00'
        });

        const tx = randomUUID();

        const payment = await Payment.create({
            order_id: order.id,
            payment_method: 'card',
            payment_status: 'paid',
            amount: '10.00',
            transaction_reference: tx
        });

        await Attempt.create({
            provider: 'payable',
            environment: 'sandbox',
            payment_id: payment.id,
            order_id: order.id,
            merchant_invoice_ref: randomUUID(),
            provider_order_id: randomUUID(),
            provider_transaction_id: tx,
            expected_amount: '10.00',
            currency: 'LKR',
            status: 'confirmed'
        });

        const result = await review.getPaymentOverview(
            String(payment.id)
        );

        assert.equal(result.gatewayStatus, 'confirmed');
        assert.equal(
            result.refundBalance.availableAmount,
            '10.00'
        );
        assert.equal(result.refundDispatchEnabled, false);
        assert.equal(result.refundReservationEnabled, false);
    });

    await t.test('missing payment is rejected', async () => {
        await assert.rejects(
            review.getPaymentOverview('999999999'),
            { code: 'PAYMENT_UNAVAILABLE' }
        );
    });
});
