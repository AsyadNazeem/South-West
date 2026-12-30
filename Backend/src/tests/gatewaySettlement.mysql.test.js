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
const { createGatewayAdmin } = require(
    '../services/gatewayAdminService'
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
    await require('../migrations/20261215130000-add-payable-direct-attempt-provenance').up(q);
    await evidenceMigration.up(q);

    const reconciliationMigration = require(
        '../migrations/20261210220000-create-gateway-reconciliation'
    );

    await reconciliationMigration.up(q);
    await require('../migrations/20261211130000-create-gateway-recovery-audit').up(q);


    const Attempt = require(
        '../models/GatewayPaymentAttempt'
    )(db, D);

    const Invoice = require('../models/Invoice')(db, D);
    await Invoice.sync();
    const invoiceMigration = require('../migrations/20261211010000-create-gateway-invoice-records');
    await invoiceMigration.up(q);
    await invoiceMigration.down(q);
    await invoiceMigration.up(q);
    await require('../migrations/20261215100000-add-gateway-outbox-delivery-metadata').up(q);
    await require('../migrations/20261215120000-add-gateway-notification-manual-retry').up(q);

    const InventoryStock = require('../models/InventoryStock')(db, D);
    const InventoryStockMovement = require('../models/InventoryStockMovement')(db, D);
    const OrderItem = require('../models/OrderItem')(db, D);

    await InventoryStock.sync();
    await InventoryStockMovement.sync();
    await OrderItem.sync();

    await require('../migrations/20261212143000-create-order-stock-reservations').up(q);

    const models = {
        InventoryStock,
        InventoryStockMovement,
        OrderItem,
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

        const attempt = await Attempt.create({
            provider: 'payable',
            environment: 'sandbox',
            provenance: 'synthetic_test',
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

        if (options.liveEvidence === true) {
            await db.query(`
                UPDATE gateway_payment_evidence
                SET environment = 'live'
                WHERE event_digest = ?
                  AND environment = 'sandbox'
            `, { replacements: [digest] });
        }

        let stock = null;

        if (['payable_sdk_sandbox', 'payable_direct_sandbox', 'live_provider']
            .includes(attempt.provenance)) {
            stock = await InventoryStock.create({
                item_id: order.id,
                variant_id: order.id,
                location_id: 1,
                quantity_on_hand: '10.000',
                quantity_reserved: '2.000'
            });

            await OrderItem.create({
                order_id: order.id,
                item_id: order.id,
                variant_id: order.id,
                quantity: '2.000',
                unit_price: '5.00',
                line_total: '10.00'
            });

            await db.query(`
                INSERT INTO order_stock_reservations
                    (order_id, stock_id, quantity, status)
                VALUES (:orderId, :stockId, '2.000', 'reserved')
            `, {
                replacements: {
                    orderId: order.id,
                    stockId: stock.id
                }
            });
        }

        return { order, payment, attempt, data, digest, invoice, stock };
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

    await t.test('disabled gateway cannot settle', () => {
        assert.throws(
            () => createGatewaySettlement({
                models,
                env: {}
            }),
            /Sandbox settlement required/
        );
    });

    await t.test('non-disposable database is rejected', async () => {
        const unsafe = createGatewaySettlement({
            models: {
                ...models,
                sequelize: { options: {} }
            },
            env
        });

        await assert.rejects(
            unsafe.settle('a'.repeat(64)),
            /Disposable database required/
        );
    });

    await t.test('synthetic success settles all four records', async () => {
        const f = await fixture();

        const result = await settlement.settle(f.digest);

        assert.equal(result.status, 'settled');
        assert.equal(result.alreadySettled, false);

        await f.order.reload();
        await f.payment.reload();
        await f.attempt.reload();

        assert.equal(f.order.payment_status, 'paid');
        assert.equal(f.order.status, 'pending');
        assert.equal(f.payment.payment_status, 'paid');
        assert.ok(f.payment.payment_date);

        assert.equal(
            f.payment.transaction_reference,
            f.data.payableTransactionId
        );

        assert.equal(f.attempt.status, 'confirmed');

        assert.equal(
            await evidenceStatus(f.digest),
            'settled'
        );
    });

    await t.test('synthetic success cannot settle an SDK-provenance attempt', async () => {
        const f = await fixture({ attempt: { provenance: 'payable_sdk_sandbox' } });
        const result = await settlement.settle(f.digest);
        assert.equal(result.reason, 'UNMAPPED_PROVIDER_STATUS');
        await unchanged(f);
    });

    await t.test('invoice and durable notification survive replay, delivery failure and expired claims', async () => {
        const f = await fixture();
        await settlement.settle(f.digest);
        await settlement.settle(f.digest);
        await f.invoice.reload();
        assert.equal(f.invoice.paid_amount, '10.00');
        assert.equal(f.invoice.balance_amount, '0.00');
        assert.equal(f.invoice.status, 'paid');
        const { deliverNext, DeliveryFailure } = require('../services/gatewayPaymentOutbox');
        const keys = [];
        // Isolate this worker from events scheduled by earlier cases.
        await db.query("UPDATE gateway_payment_outbox SET available_at=NOW()+INTERVAL 1 DAY WHERE payment_id <> ?", {
            replacements: [f.payment.id]
        });
        const run = transport => deliverNext({ sequelize: db, transport, deduplicates: true });
        assert.equal(await run(), 'disabled');
        assert.equal(await run(async event => { keys.push(event.idempotencyKey); throw new DeliveryFailure('not_accepted'); }), 'retry');
        await db.query("UPDATE gateway_payment_outbox SET status='processing', claim_token=UUID(), available_at=NOW()-INTERVAL 1 SECOND WHERE payment_id=?", {
            replacements: [f.payment.id]
        });
        assert.equal(await run(async event => { keys.push(event.idempotencyKey); return { accepted: true }; }), 'sent');
        assert.equal(await run(async () => assert.fail()), 'idle');
        assert.deepEqual(keys, Array(2).fill('gateway-payment-confirmed:' + f.payment.id));
        await assert.rejects(invoiceMigration.down(q), /Preserve gateway invoice history/);
    });

    await t.test('multiple checkout invoices require reconciliation without financial writes', async () => {
        const f = await fixture();
        await Invoice.create({ order_id: f.order.id, invoice_number: randomUUID(), invoice_date: new Date() });
        assert.equal((await settlement.settle(f.digest)).reason, 'INVOICE_ASSOCIATION_CONFLICT');
        assert.equal((await f.payment.reload()).payment_status, 'pending');
        assert.equal((await f.invoice.reload()).paid_amount, '0.00');
    });

    await t.test('duplicate settlement is idempotent', async () => {
        const f = await fixture();

        await settlement.settle(f.digest);

        const second = await settlement.settle(f.digest);

        assert.equal(second.status, 'settled');
        assert.equal(second.alreadySettled, true);
    });

    await t.test('concurrent settlement updates only once', async () => {
        const f = await fixture();

        const results = await Promise.all(
            Array.from({ length: 8 }, () =>
                settlement.settle(f.digest)
            )
        );

        assert.equal(
            results.filter(r => !r.alreadySettled).length,
            1
        );

        assert.ok(results.every(r => r.status === 'settled'));
    });

    await t.test('amount mismatch cannot settle', async () => {
        const f = await fixture({
            webhook: { payableAmount: '11.00' }
        });

        const result = await settlement.settle(f.digest);

        assert.equal(result.reason, 'AMOUNT_MISMATCH');

        await unchanged(f);
    });

    await t.test('cancelled order cannot settle', async () => {
        const f = await fixture({
            order: { status: 'cancelled' }
        });

        const result = await settlement.settle(f.digest);

        assert.equal(
            result.reason,
            'INELIGIBLE_FINANCIAL_STATE'
        );

        await unchanged(f);
    });

    await t.test('late success retains evidence', async () => {
        const f = await fixture({
            attempt: { status: 'expired' }
        });

        const result = await settlement.settle(f.digest);

        assert.equal(result.reason, 'LATE_PAYMENT_SUCCESS');

        await unchanged(f);
    });

    await t.test('conflicting reference cannot settle', async () => {
        const f = await fixture({
            attempt: {
                provider_order_id: randomUUID()
            }
        });

        const result = await settlement.settle(f.digest);

        assert.equal(result.reason, 'REFERENCE_CONFLICT');

        await unchanged(f);
    });

    await t.test('Direct provenance remains protected from existing settlement modes', async () => {
        const isolatedSdk = createGatewaySettlement({
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true'
            }
        });

        for (const service of [settlement, isolatedSdk]) {
            for (const statusCode of ['1', '2', '9001']) {
                const f = await fixture({
                    attempt: {
                        provenance: 'payable_direct_sandbox'
                    },
                    webhook: { statusCode }
                });

                const result = await service.settle(f.digest);

                assert.equal(
                    result.reason,
                    'UNMAPPED_PROVIDER_STATUS'
                );

                await unchanged(f);
                await f.invoice.reload();

                assert.equal(f.invoice.paid_amount, '0.00');
                assert.equal(f.invoice.balance_amount, '10.00');
                assert.equal(f.invoice.status, 'draft');

                const [queued] = await db.query(
                    'SELECT payment_id FROM gateway_payment_outbox WHERE payment_id=?',
                    { replacements: [f.payment.id] }
                );

                assert.equal(queued.length, 0);
            }
        }
    });

    await t.test('isolated Direct success settles payment and stock exactly once', async () => {
        const service = createGatewaySettlement({
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_TEST_DIRECT_SETTLEMENT: 'true'
            }
        });

        const f = await fixture({
            attempt: { provenance: 'payable_direct_sandbox' },
            webhook: { statusCode: '1' }
        });

        const results = await Promise.all(
            Array.from({ length: 8 }, () => service.settle(f.digest))
        );

        assert.ok(results.every(r => r.status === 'settled'));
        assert.equal(
            results.filter(r => !r.alreadySettled).length, 1
        );

        await Promise.all([
            f.order.reload(),
            f.payment.reload(),
            f.attempt.reload(),
            f.invoice.reload(),
            f.stock.reload()
        ]);

        assert.equal(f.order.payment_status, 'paid');
        assert.equal(f.order.status, 'pending');
        assert.equal(f.payment.payment_status, 'paid');
        assert.equal(f.attempt.status, 'confirmed');
        assert.equal(f.invoice.status, 'paid');
        assert.equal(f.invoice.paid_amount, '10.00');
        assert.equal(f.invoice.balance_amount, '0.00');
        assert.equal(f.stock.quantity_on_hand, '8.000');
        assert.equal(f.stock.quantity_reserved, '0.000');
        assert.equal(await evidenceStatus(f.digest), 'settled');

        const [reservations] = await db.query(
            'SELECT status FROM order_stock_reservations WHERE order_id=?',
            { replacements: [f.order.id] }
        );

        assert.equal(reservations.length, 1);
        assert.equal(reservations[0].status, 'consumed');

        assert.equal(await InventoryStockMovement.count({
            where: {
                reference_type: 'order',
                reference_id: f.order.id,
                movement_type: 'sale'
            }
        }), 1);

        assert.equal(
            (await service.settle(f.digest)).alreadySettled,
            true
        );
    });

    await t.test('isolated Direct mode rejects non-disposable databases', async () => {
        const service = createGatewaySettlement({
            models: { ...models, sequelize: { options: {} } },
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_TEST_DIRECT_SETTLEMENT: 'true'
            }
        });

        await assert.rejects(
            service.settle('a'.repeat(64)),
            /Disposable database required/
        );
    });

    await t.test('Direct settlement rejects unsafe payment evidence', async () => {
        const service = createGatewaySettlement({
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_TEST_DIRECT_SETTLEMENT: 'true'
            }
        });

        for (const [options, reason] of [
            [
                { webhook: { payableAmount: '11.00' } },
                'AMOUNT_MISMATCH'
            ],
            [
                { webhook: { statusCode: '2' } },
                'UNMAPPED_PROVIDER_STATUS'
            ],
            [
                { webhook: { statusCode: '9001' } },
                'UNMAPPED_PROVIDER_STATUS'
            ],
            [
                { webhook: { statusCode: '99' } },
                'UNMAPPED_PROVIDER_STATUS'
            ],
            [
                { attempt: { provider_order_id: randomUUID() } },
                'REFERENCE_CONFLICT'
            ],
            [
                { attempt: { status: 'expired' } },
                'LATE_PAYMENT_SUCCESS'
            ]
        ]) {
            const f = await fixture({
                ...options,
                attempt: {
                    provenance: 'payable_direct_sandbox',
                    ...options.attempt
                },
                webhook: {
                    statusCode: '1',
                    ...options.webhook
                }
            });

            assert.equal(
                (await service.settle(f.digest)).reason,
                reason
            );

            await unchanged(f);
            await f.stock.reload();
            await f.invoice.reload();

            assert.equal(f.stock.quantity_on_hand, '10.000');
            assert.equal(f.stock.quantity_reserved, '2.000');
            assert.equal(f.invoice.paid_amount, '0.00');
        }
    });

    await t.test('Direct settlement rolls back all financial and stock changes', async () => {
        const service = createGatewaySettlement({
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_TEST_DIRECT_SETTLEMENT: 'true'
            }
        });

        const f = await fixture({
            attempt: { provenance: 'payable_direct_sandbox' },
            webhook: { statusCode: '1' }
        });

        await db.query(`
            CREATE TRIGGER reject_direct_settlement
            BEFORE UPDATE ON gateway_payment_evidence
            FOR EACH ROW
            SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Direct fixture rollback'
        `);

        try {
            await assert.rejects(
                service.settle(f.digest),
                /Direct fixture rollback/
            );

            await unchanged(f);
            await f.stock.reload();
            await f.invoice.reload();

            assert.equal(f.stock.quantity_on_hand, '10.000');
            assert.equal(f.stock.quantity_reserved, '2.000');
            assert.equal(f.invoice.status, 'draft');
            assert.equal(f.invoice.paid_amount, '0.00');

            assert.equal(await InventoryStockMovement.count({
                where: {
                    reference_type: 'order',
                    reference_id: f.order.id,
                    movement_type: 'sale'
                }
            }), 0);

            const [reservations] = await db.query(
                'SELECT status FROM order_stock_reservations WHERE order_id=?',
                { replacements: [f.order.id] }
            );

            assert.equal(reservations.length, 1);
            assert.equal(reservations[0].status, 'reserved');

            const [queued] = await db.query(
                'SELECT payment_id FROM gateway_payment_outbox WHERE payment_id=?',
                { replacements: [f.payment.id] }
            );

            assert.equal(queued.length, 0);

        } finally {
            await db.query('DROP TRIGGER reject_direct_settlement');
        }

        assert.equal(
            (await service.settle(f.digest)).status,
            'settled'
        );
    });

    await t.test('Direct settlement rejects duplicate provider transactions', async () => {
        const service = createGatewaySettlement({
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_TEST_DIRECT_SETTLEMENT: 'true'
            }
        });

        const first = await fixture({
            attempt: { provenance: 'payable_direct_sandbox' },
            webhook: { statusCode: '1' }
        });

        assert.equal(
            (await service.settle(first.digest)).status,
            'settled'
        );

        const second = await fixture({
            attempt: { provenance: 'payable_direct_sandbox' },
            webhook: {
                statusCode: '1',
                payableTransactionId: first.data.payableTransactionId
            }
        });

        assert.equal(
            (await service.settle(second.digest)).reason,
            'DUPLICATE_PROVIDER_TRANSACTION_REFERENCE'
        );

        await unchanged(second);
        await second.stock.reload();
        await second.invoice.reload();

        assert.equal(second.stock.quantity_on_hand, '10.000');
        assert.equal(second.stock.quantity_reserved, '2.000');
        assert.equal(second.invoice.paid_amount, '0.00');
    });

    await t.test('isolated Live success settles payment and stock exactly once', async () => {
        const service = createGatewaySettlement({
            simulateLive: true,
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_ENVIRONMENT: 'live',
                PAYABLE_LIVE_ENABLED: 'true',
                PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk'
            }
        });

        const f = await fixture({
            liveEvidence: true,
            attempt: { environment: 'live', provenance: 'live_provider' },
            webhook: { statusCode: '1' }
        });

        const results = await Promise.all(
            Array.from({ length: 8 }, () => service.settle(f.digest))
        );

        assert.ok(results.every(r => r.status === 'settled'));
        assert.equal(
            results.filter(r => !r.alreadySettled).length, 1
        );

        await Promise.all([
            f.order.reload(),
            f.payment.reload(),
            f.attempt.reload(),
            f.invoice.reload(),
            f.stock.reload()
        ]);

        assert.equal(f.order.payment_status, 'paid');
        assert.equal(f.order.status, 'pending');
        assert.equal(f.payment.payment_status, 'paid');
        assert.equal(f.attempt.status, 'confirmed');
        assert.equal(f.invoice.status, 'paid');

        const [queued] = await db.query(
            'SELECT payment_id FROM gateway_payment_outbox WHERE payment_id=?',
            { replacements: [f.payment.id] }
        );

        assert.equal(queued.length, 1);

        assert.equal(f.invoice.paid_amount, '10.00');
        assert.equal(f.invoice.balance_amount, '0.00');
        assert.equal(f.stock.quantity_on_hand, '8.000');
        assert.equal(f.stock.quantity_reserved, '0.000');
        assert.equal(await evidenceStatus(f.digest), 'settled');

        const [reservations] = await db.query(
            'SELECT status FROM order_stock_reservations WHERE order_id=?',
            { replacements: [f.order.id] }
        );

        assert.equal(reservations.length, 1);
        assert.equal(reservations[0].status, 'consumed');

        assert.equal(await InventoryStockMovement.count({
            where: {
                reference_type: 'order',
                reference_id: f.order.id,
                movement_type: 'sale'
            }
        }), 1);

        assert.equal(
            (await service.settle(f.digest)).alreadySettled,
            true
        );
    });

    await t.test('isolated Live mode rejects non-disposable databases', async () => {
        const service = createGatewaySettlement({
            simulateLive: true,
            models: { ...models, sequelize: { options: {} } },
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_ENVIRONMENT: 'live',
                PAYABLE_LIVE_ENABLED: 'true',
                PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk'
            }
        });

        await assert.rejects(
            service.settle('a'.repeat(64)),
            /Disposable database required/
        );
    });

    await t.test('Live settlement rejects unsafe payment evidence', async () => {
        const service = createGatewaySettlement({
            simulateLive: true,
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_ENVIRONMENT: 'live',
                PAYABLE_LIVE_ENABLED: 'true',
                PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk'
            }
        });

        for (const [options, reason] of [
            [
                { webhook: { payableAmount: '11.00' } },
                'AMOUNT_MISMATCH'
            ],
            [
                { webhook: { statusCode: '2' } },
                'UNMAPPED_PROVIDER_STATUS'
            ],
            [
                { webhook: { statusCode: '9001' } },
                'UNMAPPED_PROVIDER_STATUS'
            ],
            [
                { webhook: { statusCode: '99' } },
                'UNMAPPED_PROVIDER_STATUS'
            ],
            [
                { attempt: { provider_order_id: randomUUID() } },
                'REFERENCE_CONFLICT'
            ],
            [
                { attempt: { status: 'expired' } },
                'LATE_PAYMENT_SUCCESS'
            ]
        ]) {
            const f = await fixture({
            liveEvidence: true,
                ...options,
                attempt: {
                    environment: 'live', provenance: 'live_provider',
                    ...options.attempt
                },
                webhook: {
                    statusCode: '1',
                    ...options.webhook
                }
            });

            assert.equal(
                (await service.settle(f.digest)).reason,
                reason
            );

            await unchanged(f);
            await f.stock.reload();
            await f.invoice.reload();

            assert.equal(f.stock.quantity_on_hand, '10.000');
            assert.equal(f.stock.quantity_reserved, '2.000');
            assert.equal(f.invoice.paid_amount, '0.00');
        }
    });

    await t.test('Live settlement rolls back all financial and stock changes', async () => {
        const service = createGatewaySettlement({
            simulateLive: true,
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_ENVIRONMENT: 'live',
                PAYABLE_LIVE_ENABLED: 'true',
                PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk'
            }
        });

        const f = await fixture({
            liveEvidence: true,
            attempt: { environment: 'live', provenance: 'live_provider' },
            webhook: { statusCode: '1' }
        });

        await db.query(`
            CREATE TRIGGER reject_live_settlement
            BEFORE UPDATE ON gateway_payment_evidence
            FOR EACH ROW
            SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Live fixture rollback'
        `);

        try {
            await assert.rejects(
                service.settle(f.digest),
                /Live fixture rollback/
            );

            await unchanged(f);
            await f.stock.reload();
            await f.invoice.reload();

            assert.equal(f.stock.quantity_on_hand, '10.000');
            assert.equal(f.stock.quantity_reserved, '2.000');
            assert.equal(f.invoice.status, 'draft');
            assert.equal(f.invoice.paid_amount, '0.00');

            assert.equal(await InventoryStockMovement.count({
                where: {
                    reference_type: 'order',
                    reference_id: f.order.id,
                    movement_type: 'sale'
                }
            }), 0);

            const [reservations] = await db.query(
                'SELECT status FROM order_stock_reservations WHERE order_id=?',
                { replacements: [f.order.id] }
            );

            assert.equal(reservations.length, 1);
            assert.equal(reservations[0].status, 'reserved');

            const [queued] = await db.query(
                'SELECT payment_id FROM gateway_payment_outbox WHERE payment_id=?',
                { replacements: [f.payment.id] }
            );

            assert.equal(queued.length, 0);

        } finally {
            await db.query('DROP TRIGGER reject_live_settlement');
        }

        assert.equal(
            (await service.settle(f.digest)).status,
            'settled'
        );
    });

    await t.test('Live settlement rejects duplicate provider transactions', async () => {
        const service = createGatewaySettlement({
            simulateLive: true,
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_ENVIRONMENT: 'live',
                PAYABLE_LIVE_ENABLED: 'true',
                PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk'
            }
        });

        const first = await fixture({
            liveEvidence: true,
            attempt: { environment: 'live', provenance: 'live_provider' },
            webhook: { statusCode: '1' }
        });

        assert.equal(
            (await service.settle(first.digest)).status,
            'settled'
        );

        const second = await fixture({
            liveEvidence: true,
            attempt: { environment: 'live', provenance: 'live_provider' },
            webhook: {
                statusCode: '1',
                payableTransactionId: first.data.payableTransactionId
            }
        });

        assert.equal(
            (await service.settle(second.digest)).reason,
            'DUPLICATE_PROVIDER_TRANSACTION_REFERENCE'
        );

        await unchanged(second);
        await second.stock.reload();
        await second.invoice.reload();

        assert.equal(second.stock.quantity_on_hand, '10.000');
        assert.equal(second.stock.quantity_reserved, '2.000');
        assert.equal(second.invoice.paid_amount, '0.00');
    });


    await t.test('live settlement preserves environment and provenance boundaries', async () => {
        const service = createGatewaySettlement({
            models,
            simulateLive: true,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_ENVIRONMENT: 'live',
                PAYABLE_LIVE_ENABLED: 'true',
                PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk'
            }
        });

        for (const [options, reason] of [
            [{
                attempt: {
                    environment: 'live',
                    provenance: 'live_provider'
                }
            }, 'EVIDENCE_NOT_FOUND'],
            [{
                liveEvidence: true,
                attempt: {
                    environment: 'sandbox',
                    provenance: 'payable_direct_sandbox'
                }
            }, 'UNKNOWN_INVOICE'],
            [{
                liveEvidence: true,
                attempt: {
                    environment: 'live',
                    provenance: 'payable_direct_sandbox'
                }
            }, 'UNMAPPED_PROVIDER_STATUS']
        ]) {
            const f = await fixture({
                ...options,
                webhook: { statusCode: '1' }
            });

            assert.equal(
                (await service.settle(f.digest)).reason,
                reason
            );

            await unchanged(f);
            await f.stock.reload();
            await f.invoice.reload();

            assert.equal(f.stock.quantity_on_hand, '10.000');
            assert.equal(f.stock.quantity_reserved, '2.000');
            assert.equal(f.invoice.paid_amount, '0.00');

            const [queued] = await db.query(
                'SELECT payment_id FROM gateway_payment_outbox WHERE payment_id=?',
                { replacements: [f.payment.id] }
            );

            assert.equal(queued.length, 0);

            const [journal] = await db.query(
                'SELECT environment FROM gateway_reconciliation WHERE event_digest=?',
                { replacements: [f.digest] }
            );

            assert.equal(journal.length,
                reason === 'EVIDENCE_NOT_FOUND' ? 0 : 1);

            assert.ok(journal.every(r => r.environment === 'live'));
        }

        await assert.rejects(
            service.recoverTerminalFailure('a'.repeat(64), 1),
            /TERMINAL_RECOVERY_UNAVAILABLE/
        );
    });

    await t.test('actual candidate status remains disabled', async () => {
        const f = await fixture({
            webhook: { statusCode: '1' }
        });

        const result = await settlement.settle(f.digest);

        assert.equal(
            result.reason,
            'UNMAPPED_PROVIDER_STATUS'
        );

        await unchanged(f);
    });

    await t.test('isolated SDK-provenance status 1 follows the real settlement branch without provider I/O', async () => {
        const isolatedActualSettlement = createGatewaySettlement({
            models,
            env: {
                ...env,
                NODE_ENV: 'test',
                PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true'
            }
        });
        const f = await fixture({
            attempt: { provenance: 'payable_sdk_sandbox' },
            webhook: { statusCode: '1' }
        });

        const results = await Promise.all([
            isolatedActualSettlement.settle(f.digest),
            isolatedActualSettlement.settle(f.digest)
        ]);
        assert.deepEqual(results.map(entry => entry.status), ['settled', 'settled']);
        assert.equal(results.filter(entry => entry.alreadySettled === true).length, 1);
        const result = results.find(entry => entry.alreadySettled !== true);

        await f.stock.reload();
        assert.equal(f.stock.quantity_on_hand, '8.000');
        assert.equal(f.stock.quantity_reserved, '0.000');

        const [reservations] = await db.query(`
            SELECT status FROM order_stock_reservations
            WHERE order_id = :orderId
        `, { replacements: { orderId: f.order.id } });

        assert.equal(reservations.length, 1);
        assert.equal(reservations[0].status, 'consumed');

        const movementWhere = {
            reference_type: 'order',
            reference_id: f.order.id,
            movement_type: 'sale'
        };

        assert.equal(await InventoryStockMovement.count({
            where: movementWhere
        }), 1);

        const replay = await isolatedActualSettlement.settle(f.digest);
        assert.equal(replay.status, 'settled');
        assert.equal(replay.alreadySettled, true);

        await f.stock.reload();
        assert.equal(f.stock.quantity_on_hand, '8.000');
        assert.equal(f.stock.quantity_reserved, '0.000');

        assert.equal(await InventoryStockMovement.count({
            where: movementWhere
        }), 1);


        assert.equal(result.status, 'settled');
        await f.order.reload();
        await f.payment.reload();
        await f.invoice.reload();
        assert.equal(f.payment.payment_status, 'paid');
        assert.equal(f.order.payment_status, 'paid');
        assert.equal(f.order.status, 'pending');
        assert.equal(f.invoice.paid_amount, '10.00');
        assert.equal(f.invoice.balance_amount, '0.00');
        assert.equal(await evidenceStatus(f.digest), 'settled');
    });

    await t.test('isolated actual-status test mode rejects non-disposable database connections', async () => {
        const unsafe = createGatewaySettlement({
            models: { ...models, sequelize: { options: {} } },
            env: { ...env, NODE_ENV: 'test', PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true' }
        });
        await assert.rejects(unsafe.settle('a'.repeat(64)), /Disposable database required/);
    });

    await t.test('admin recovery reprocesses stored verified evidence and audits the outcome', async () => {
        const testEnv = {
            ...env,
            NODE_ENV: 'test',
            PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true'
        };
        const admin = createGatewayAdmin({ models, env: testEnv });
        const f = await fixture({
            attempt: { provenance: 'payable_sdk_sandbox' },
            webhook: { statusCode: '1' }
        });
        const outcome = await admin.recoverPaymentEvidence({
            digest: f.digest,
            adminId: '42'
        });
        assert.equal(outcome.status, 'settled');
        const [rows] = await db.query(`
            SELECT provider, environment, event_digest, admin_id, status
            FROM gateway_payment_recovery_audit
            WHERE event_digest = :digest
        `, { replacements: { digest: f.digest } });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].provider, 'payable');
        assert.equal(rows[0].environment, 'sandbox');
        assert.equal(String(rows[0].admin_id), '42');
        assert.equal(rows[0].status, 'settled');
        await assert.rejects(
            admin.recoverPaymentEvidence({ digest: f.digest, adminId: '42' }),
            { code: 'EVIDENCE_UNAVAILABLE' }
        );
        const [auditRows] = await db.query(
            'SELECT id FROM gateway_payment_recovery_audit WHERE event_digest = :digest',
            { replacements: { digest: f.digest } }
        );
        assert.equal(auditRows.length, 1);
    });

    function terminalService(verifyTerminalFailure) {
        return createGatewaySettlement({
            models,
            env: { ...env, NODE_ENV: 'test', PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true' },
            verifyTerminalFailure
        });
    }

    const proof = async digest => ({
        digest, outcome: 'irreversible_failure', reference: 'fixture-confirmation'
    });

    async function terminalFixture() {
        return fixture({
            attempt: { provenance: 'payable_sdk_sandbox' },
            webhook: { statusCode: '2' }
        });
    }

    await t.test('signed failure alone and unverified recovery leave stock reserved', async () => {
        const f = await terminalFixture();
        const service = terminalService();
        assert.deepEqual(await service.settle(f.digest), { status: 'provider_attempt_failed' });
        await assert.rejects(service.recoverTerminalFailure(f.digest, '42'), /TERMINAL_RECOVERY_UNAVAILABLE/);
        await assert.rejects(terminalService(proof).recoverTerminalFailure(f.digest, null), /TERMINAL_RECOVERY_UNAVAILABLE/);
        await f.stock.reload();
        assert.equal(f.stock.quantity_reserved, '2.000');
    });

    await t.test('a locked fractional reservation prevents lowering the inventory floor', async () => {
        const f = await terminalFixture();
        await db.query('UPDATE order_stock_reservations SET quantity = ? WHERE stock_id = ?', {
            replacements: ['1.750', f.stock.id]
        });
        const { validateReservedBalance } = require('../services/gatewayStockReservationService');
        await db.transaction(async transaction => {
            const stock = await InventoryStock.findByPk(f.stock.id, { transaction, lock: transaction.LOCK.UPDATE });
            assert.equal(await validateReservedBalance({ sequelize: db, stock, transaction, floor: '1.749' }), false);
            assert.equal(await validateReservedBalance({ sequelize: db, stock, transaction, floor: '1.750' }), true);
            assert.equal(await validateReservedBalance({ sequelize: db, stock, transaction, floor: '0' }), false);
        });
        await assert.rejects(terminalService(proof).recoverTerminalFailure(f.digest, '42'), /STOCK_RESERVATION_QUANTITY_MISMATCH/);
        await f.stock.reload();
        assert.equal(f.stock.quantity_reserved, '2.000');
    });

    await t.test('concurrent verified recovery releases once and late success reconciles', async () => {
        const f = await terminalFixture();
        const service = terminalService(proof);
        const results = await Promise.all([
            service.recoverTerminalFailure(f.digest, '42'),
            service.recoverTerminalFailure(f.digest, '42')
        ]);
        assert.deepEqual(results.map(result => result.alreadyReleased).sort(), [false, true]);
        const [audit] = await db.query(
            'SELECT admin_id FROM gateway_payment_recovery_audit WHERE event_digest = ?',
            { replacements: [f.digest] }
        );
        assert.deepEqual(audit.map(row => String(row.admin_id)), ['42']);
        await f.stock.reload();
        await f.payment.reload();
        assert.equal(f.stock.quantity_on_hand, '10.000');
        assert.equal(f.stock.quantity_reserved, '0.000');
        assert.equal(f.payment.payment_status, 'failed');
        const success = await ingestion.ingest(notification(f.attempt.merchant_invoice_ref, { ...f.data, statusCode: '1' }));
        assert.equal((await service.settle(success.digest)).reason, 'LATE_PAYMENT_SUCCESS');
        await f.stock.reload();
        assert.equal(f.stock.quantity_on_hand, '10.000');
        const [outbox] = await db.query('SELECT payment_id FROM gateway_payment_outbox WHERE payment_id=?',
            { replacements: [f.payment.id] });
        assert.equal(outbox.length, 0);
    });

    await t.test('fixture-confirmed cancellation releases the hold without recording a payment', async () => {
        const f = await terminalFixture();
        const { finalityVerifier } = require('./fixtures/gatewayCheckoutScenario');
        const service = terminalService(finalityVerifier('cancelled', f.digest));
        assert.equal((await service.recoverTerminalFailure(f.digest, '42')).status, 'released');
        assert.equal((await service.recoverTerminalFailure(f.digest, '42')).alreadyReleased, true);
        assert.equal((await f.order.reload()).payment_status, 'unpaid');
        assert.equal((await f.payment.reload()).payment_status, 'cancelled');
        const { readPaymentOutcome } = require('../services/gatewayPaymentOutcome');
        const outcome = await readPaymentOutcome({
            sequelize: db, order: f.order, payment: f.payment, attempts: [await f.attempt.reload()]
        });
        assert.equal(outcome.gatewayStatus, 'terminal_cancellation');
        assert.equal((await f.stock.reload()).quantity_on_hand, '10.000');
        assert.equal(f.stock.quantity_reserved, '0.000');
        const [[outbox]] = await db.query('SELECT COUNT(*) AS total FROM gateway_payment_outbox WHERE payment_id=?',
            { replacements: [f.payment.id] });
        assert.equal(Number(outbox.total), 0);
        const success = await ingestion.ingest(notification(f.attempt.merchant_invoice_ref, { ...f.data, statusCode: '1' }));
        assert.equal((await service.settle(success.digest)).reason, 'LATE_PAYMENT_SUCCESS');
        assert.equal((await f.payment.reload()).payment_status, 'cancelled');
    });

    await t.test('stored success wins over concurrent terminal release', async () => {
        const f = await terminalFixture();
        const service = terminalService(proof);
        const success = await ingestion.ingest(notification(f.attempt.merchant_invoice_ref, { ...f.data, statusCode: '1' }));
        const [release, settled] = await Promise.all([
            service.recoverTerminalFailure(f.digest, '42'), service.settle(success.digest)
        ]);
        assert.equal(release.status, 'needs_reconciliation');
        assert.equal(settled.status, 'settled');
        await f.stock.reload();
        assert.equal(f.stock.quantity_on_hand, '8.000');
    });

    await t.test('terminal recovery rolls back stock and financial state when audit persistence fails', async () => {
        const f = await terminalFixture();
        await db.query(`CREATE TRIGGER fixture_fail_recovery_audit BEFORE INSERT ON gateway_payment_recovery_audit
            FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture audit failure'`);
        try {
            await assert.rejects(terminalService(proof).recoverTerminalFailure(f.digest, '42'), /fixture audit failure/);
        } finally {
            await db.query('DROP TRIGGER fixture_fail_recovery_audit');
        }
        await f.stock.reload();
        await f.payment.reload();
        await f.attempt.reload();
        assert.equal(f.stock.quantity_reserved, '2.000');
        assert.equal(f.payment.payment_status, 'pending');
        assert.equal(f.attempt.status, 'awaiting_payment');
    });

    await t.test('unknown status cannot settle', async () => {
        const f = await fixture({
            webhook: { statusCode: '99' }
        });

        const result = await settlement.settle(f.digest);

        assert.equal(
            result.reason,
            'UNMAPPED_PROVIDER_STATUS'
        );

        await unchanged(f);
    });

    await t.test('COD remains unaffected', async () => {
        const f = await fixture({
            payment: { payment_method: 'cash' }
        });

        const result = await settlement.settle(f.digest);

        assert.equal(
            result.reason,
            'INELIGIBLE_PAYMENT_METHOD'
        );

        await unchanged(f);
    });

    await t.test('unknown invoice remains recoverable', async () => {
        const { digest } = await ingestion.ingest(
            notification(randomUUID())
        );

        const result = await settlement.settle(digest);

        assert.equal(result.reason, 'UNKNOWN_INVOICE');

        assert.equal(
            await evidenceStatus(digest),
            'needs_reconciliation'
        );
    });

    await t.test('tampered stored evidence cannot settle', async () => {
        const f = await fixture();

        await db.query(`
            UPDATE gateway_payment_evidence
            SET signed_amount = '20.00'
            WHERE event_digest = :digest
        `, {
            replacements: { digest: f.digest }
        });

        const result = await settlement.settle(f.digest);

        assert.equal(
            result.reason,
            'INVALID_STORED_EVIDENCE'
        );

        await unchanged(f);
    });

    await t.test('multiple payments prevent settlement', async () => {
        const f = await fixture();

        await Payment.create({
            order_id: f.order.id,
            payment_method: 'card',
            payment_status: 'pending',
            amount: '10.00'
        });

        const result = await settlement.settle(f.digest);

        assert.equal(
            result.reason,
            'MULTIPLE_OR_MISSING_PAYMENTS'
        );

        await unchanged(f);
    });

    await t.test('database failure rolls back every update', async () => {
        const f = await fixture();

        await db.query(`
            CREATE TRIGGER reject_evidence_settlement
            BEFORE UPDATE ON gateway_payment_evidence
            FOR EACH ROW
            SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Synthetic settlement failure'
        `);

        try {
            await assert.rejects(
                settlement.settle(f.digest),
                /Synthetic settlement failure/
            );

            await unchanged(f);

            assert.equal(
                f.payment.transaction_reference,
                null
            );

            assert.equal(f.payment.payment_date, null);
            assert.equal((await f.invoice.reload()).status, 'draft');
            const [queued] = await db.query('SELECT payment_id FROM gateway_payment_outbox WHERE payment_id=?', {
                replacements: [f.payment.id]
            });
            assert.equal(queued.length, 0);
        } finally {
            await db.query(
                'DROP TRIGGER reject_evidence_settlement'
            );
        }

        const recovered = await settlement.settle(f.digest);

        assert.equal(recovered.status, 'settled');
    });

    await t.test(
        'payment discrepancy is durable and deduplicated',
        async () => {
            const f = await fixture({
                webhook: { payableAmount: '9.00' }
            });

            for (let i = 0; i < 3; i++) {
                const result = await settlement.settle(f.digest);

                assert.equal(
                    result.reason,
                    'AMOUNT_MISMATCH'
                );
            }

            const [rows] = await db.query(`
                SELECT *
                FROM gateway_reconciliation
                WHERE evidence_kind = 'payment'
                  AND event_digest = :digest
            `, {
                replacements: { digest: f.digest }
            });

            assert.equal(rows.length, 1);
            assert.equal(
                rows[0].reason_code,
                'AMOUNT_MISMATCH'
            );

            await unchanged(f);
        }
    );

    await t.test(
        'concurrent discrepancies create one journal entry',
        async () => {
            const f = await fixture({
                webhook: { payableAmount: '8.00' }
            });

            const results = await Promise.all(
                Array.from({ length: 8 }, () =>
                    settlement.settle(f.digest)
                )
            );

            assert.ok(results.every(result =>
                result.reason === 'AMOUNT_MISMATCH'
            ));

            const [rows] = await db.query(`
                SELECT COUNT(*) AS total
                FROM gateway_reconciliation
                WHERE evidence_kind = 'payment'
                  AND event_digest = :digest
            `, {
                replacements: { digest: f.digest }
            });

            assert.equal(Number(rows[0].total), 1);

            await unchanged(f);
        }
    );

    await t.test(
        'journal failure cannot report durable reconciliation',
        async () => {
            const f = await fixture({
                webhook: { payableAmount: '7.00' }
            });

            await db.query(`
                CREATE TRIGGER reject_reconciliation
                BEFORE INSERT ON gateway_reconciliation
                FOR EACH ROW
                SIGNAL SQLSTATE '45000'
                SET MESSAGE_TEXT = 'Synthetic journal failure'
            `);

            try {
                await assert.rejects(
                    settlement.settle(f.digest),
                    { code: 'RECONCILIATION_UNAVAILABLE' }
                );

                await unchanged(f);
            } finally {
                await db.query(
                    'DROP TRIGGER reject_reconciliation'
                );
            }

            const result = await settlement.settle(f.digest);

            assert.equal(
                result.reason,
                'AMOUNT_MISMATCH'
            );
        }
    );

    await t.test(
        'successful settlement creates no discrepancy',
        async () => {
            const f = await fixture();

            const result = await settlement.settle(f.digest);

            assert.equal(result.status, 'settled');

            const [rows] = await db.query(`
                SELECT COUNT(*) AS total
                FROM gateway_reconciliation
                WHERE evidence_kind = 'payment'
                  AND event_digest = :digest
            `, {
                replacements: { digest: f.digest }
            });

            assert.equal(Number(rows[0].total), 0);
        }
    );

    await t.test(
        'missing evidence creates no orphan journal entry',
        async () => {
            const digest = 'f'.repeat(64);

            const result = await settlement.settle(digest);

            assert.equal(
                result.reason,
                'EVIDENCE_NOT_FOUND'
            );

            const [rows] = await db.query(`
                SELECT COUNT(*) AS total
                FROM gateway_reconciliation
                WHERE event_digest = :digest
            `, {
                replacements: { digest }
            });

            assert.equal(Number(rows[0].total), 0);
        }
    );


    for (const [field, reason] of [
        [
            'payableOrderId',
            'DUPLICATE_PROVIDER_ORDER_REFERENCE'
        ],
        [
            'payableTransactionId',
            'DUPLICATE_PROVIDER_TRANSACTION_REFERENCE'
        ]
    ]) {
        await t.test(
            `duplicate ${field} cannot settle another order`,
            async () => {
                const first = await fixture();

                assert.equal(
                    (await settlement.settle(first.digest)).status,
                    'settled'
                );

                const second = await fixture({
                    webhook: {
                        [field]: first.data[field]
                    }
                });

                const result = await settlement.settle(
                    second.digest
                );

                assert.equal(
                    result.status,
                    'needs_reconciliation'
                );

                assert.equal(result.reason, reason);

                await unchanged(second);

                await first.order.reload();
                await first.payment.reload();
                await first.attempt.reload();

                assert.equal(
                    first.order.payment_status,
                    'paid'
                );

                assert.equal(
                    first.payment.payment_status,
                    'paid'
                );

                assert.equal(
                    first.attempt.status,
                    'confirmed'
                );

                await second.attempt.reload();

                assert.equal(
                    second.attempt.status,
                    'awaiting_payment'
                );

                assert.equal(
                    second.attempt.provider_transaction_id,
                    null
                );

                const replay = await settlement.settle(
                    second.digest
                );

                assert.equal(replay.reason, reason);

                const [rows] = await db.query(`
                    SELECT reason_code
                    FROM gateway_reconciliation
                    WHERE evidence_kind = 'payment'
                      AND event_digest = :digest
                `, {
                    replacements: {
                        digest: second.digest
                    }
                });

                assert.deepEqual(
                    rows.map(row => row.reason_code),
                    [reason]
                );
            }
        );
    }

    await t.test(
        'reconciliation migration supports rollback',
        async () => {
            await reconciliationMigration.down(q);
            await reconciliationMigration.up(q);

            const [rows] = await db.query(`
                SELECT COUNT(*) AS total
                FROM gateway_reconciliation
            `);

            assert.equal(Number(rows[0].total), 0);
        }
    );

});
