const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { Sequelize } = require('sequelize');
const { randomBytes } = require('node:crypto');

const { createGatewayAdmin } =
    require('../services/gatewayAdminService');

const paymentMigration =
    require('../migrations/20261210190000-create-gateway-payment-evidence');

const refundMigration =
    require('../migrations/20261210200000-create-gateway-refund-evidence');

const journalMigration =
    require('../migrations/20261210220000-create-gateway-reconciliation');

test('admin reconciliation on disposable MySQL', {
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

    const q = db.getQueryInterface();

    await paymentMigration.up(q);
    await refundMigration.up(q);
    await journalMigration.up(q);

    const service = createGatewayAdmin({
        models: { sequelize: db }
    });

    const paymentDigest = 'a'.repeat(64);
    const refundDigest = 'b'.repeat(64);

    async function insertPayment(
        digest,
        environment = 'sandbox',
        status = 'needs_reconciliation'
    ) {
        await q.bulkInsert('gateway_payment_evidence', [{
            provider: 'payable',
            environment,
            event_digest: digest,
            merchant_invoice_ref: 'test-invoice',
            provider_order_id: 'test-order',
            provider_transaction_id: 'test-transaction',
            signed_amount: '10.00',
            currency: 'LKR',
            signed_status_code: '9001',
            signed_merchant_key: 'synthetic-key',
            signed_check_value: 'A'.repeat(128),
            status,
            created_at: new Date()
        }]);
    }

    async function insertRefund(
        digest,
        environment = 'sandbox',
        status = 'needs_reconciliation'
    ) {
        await q.bulkInsert('gateway_refund_evidence', [{
            provider: 'payable',
            environment,
            event_digest: digest,
            provider_order_id: 'test-order',
            provider_refund_transaction_id: 'test-refund',
            signed_check_value: 'B'.repeat(128),
            status,
            created_at: new Date()
        }]);
    }

    await t.test('empty queue is genuinely empty', async () => {
        const result =
            await service.getReconciliationQueue();

        assert.deepEqual(result.payments, []);
        assert.deepEqual(result.refunds, []);
        assert.equal(result.readOnly, true);
    });

    await t.test('pending evidence without reasons is visible', async () => {
        await insertPayment(paymentDigest);
        await insertRefund(refundDigest);

        const result =
            await service.getReconciliationQueue();

        assert.equal(result.payments.length, 1);
        assert.equal(result.refunds.length, 1);

        assert.deepEqual(
            result.payments[0].reconciliationReasons,
            []
        );

        assert.deepEqual(
            result.refunds[0].reconciliationReasons,
            []
        );
    });

    await t.test('environment boundaries are preserved', async () => {
        await insertPayment('c'.repeat(64), 'live');
        await insertRefund('d'.repeat(64), 'live');

        const sandbox =
            await service.getReconciliationQueue();

        const live =
            await service.getReconciliationQueue({
                environment: 'live'
            });

        assert.equal(sandbox.payments.length, 1);
        assert.equal(sandbox.refunds.length, 1);
        assert.equal(live.payments.length, 1);
        assert.equal(live.refunds.length, 1);

        assert.equal(
            live.payments[0].event_digest,
            'c'.repeat(64)
        );
    });

    await t.test('settled and reviewed evidence is excluded', async () => {
        await insertPayment(
            'e'.repeat(64), 'sandbox', 'settled'
        );

        await insertRefund(
            'f'.repeat(64), 'sandbox', 'reviewed'
        );

        const result =
            await service.getReconciliationQueue();

        assert.equal(result.payments.length, 1);
        assert.equal(result.refunds.length, 1);
    });

    await t.test('signed secrets are excluded from responses', async () => {
        const result =
            await service.getReconciliationQueue();

        const serialized = JSON.stringify(result);

        assert.doesNotMatch(
            serialized,
            /signed_merchant_key|signed_check_value|synthetic-key/
        );
    });

    await t.test('queue limit applies to each evidence category', async () => {
        await insertPayment('1'.repeat(64));
        await insertRefund('2'.repeat(64));

        const result =
            await service.getReconciliationQueue({
                limit: 1
            });

        assert.equal(result.payments.length, 1);
        assert.equal(result.refunds.length, 1);
        assert.equal(result.limitPerCategory, 1);
    });


    await t.test('stored journal reasons respect evidence scope', async () => {
        const now = new Date();

        const entries = [
            ['payable', 'sandbox', 'payment',
                paymentDigest, 'AMOUNT_MISMATCH'],

            ['payable', 'sandbox', 'payment',
                paymentDigest, 'LATE_PAYMENT_SUCCESS'],

            ['payable', 'sandbox', 'refund',
                refundDigest, 'UNVERIFIED_REFUND_OUTCOME'],

            ['payable', 'live', 'payment',
                paymentDigest, 'LIVE_ONLY_REASON'],

            ['payable', 'sandbox', 'refund',
                paymentDigest, 'WRONG_KIND_REASON'],

            ['synthetic-provider', 'sandbox', 'payment',
                paymentDigest, 'OTHER_PROVIDER_REASON'],

            ['payable', 'sandbox', 'payment',
                'e'.repeat(64), 'HISTORICAL_REASON']
        ];

        await q.bulkInsert(
            'gateway_reconciliation',
            entries.map(entry => ({
                provider: entry[0],
                environment: entry[1],
                evidence_kind: entry[2],
                event_digest: entry[3],
                reason_code: entry[4],
                created_at: now,
                last_seen_at: now
            }))
        );

        const result =
            await service.getReconciliationQueue();

        const payment = result.payments.find(
            item => item.event_digest === paymentDigest
        );

        const refund = result.refunds.find(
            item => item.event_digest === refundDigest
        );

        assert.ok(payment);
        assert.ok(refund);

        assert.deepEqual(
            payment.reconciliationReasons,
            [
                'AMOUNT_MISMATCH',
                'LATE_PAYMENT_SUCCESS'
            ]
        );

        assert.deepEqual(
            refund.reconciliationReasons,
            ['UNVERIFIED_REFUND_OUTCOME']
        );

        assert.doesNotMatch(
            JSON.stringify(result),
            /LIVE_ONLY_REASON|WRONG_KIND_REASON|OTHER_PROVIDER_REASON|HISTORICAL_REASON/
        );

        const live =
            await service.getReconciliationQueue({
                environment: 'live'
            });

        assert.doesNotMatch(
            JSON.stringify(live),
            /AMOUNT_MISMATCH|LATE_PAYMENT_SUCCESS|UNVERIFIED_REFUND_OUTCOME/
        );
    });

    await t.test('missing journal fails closed', async () => {
        await journalMigration.down(q);

        await assert.rejects(
            service.getReconciliationQueue()
        );

        await journalMigration.up(q);
    });
});
