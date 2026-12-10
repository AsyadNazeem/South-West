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
    await evidenceMigration.up(q);

    const reconciliationMigration = require(
        '../migrations/20261210220000-create-gateway-reconciliation'
    );

    await reconciliationMigration.up(q);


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

    const { createGatewayRefund } = require(
        '../services/gatewayRefundService'
    );

    const { createGatewayRefundSettlement } = require(
        '../services/gatewayRefundSettlementService'
    );

    const Refund = require('../models/GatewayRefund')(db, D);

    await refundMigration.up(q);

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

    await t.test('refund migration supports rollback', async () => {
        await refundMigration.down(q);
        await refundMigration.up(q);

        const [rows] = await db.query(
            'SELECT COUNT(*) AS total FROM gateway_refund_evidence'
        );

        assert.equal(Number(rows[0].total), 0);
    });
});
