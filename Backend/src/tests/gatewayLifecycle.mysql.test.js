'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { randomBytes, randomUUID } = require('node:crypto');
const { Sequelize, DataTypes: D, UniqueConstraintError } = require('sequelize');
const migration = require('../migrations/20261210180000-create-gateway-lifecycle');
const { gatewayLifecycle } = require('../services/gatewayLifecycleService');

// Dedicated private, socket-only mysqld; never use application configuration or an existing schema.
test('gateway lifecycle on disposable MySQL', { skip: !process.env.PG6_TEST_SOCKET }, async t => {
    const socketPath = process.env.PG6_TEST_SOCKET;
    assert.match(socketPath, /^\/tmp\/sw-pg6-db\.[a-zA-Z0-9]+\/mysql\.sock$/);
    const admin = await mysql.createConnection({ user: 'root', socketPath });
    const name = 'pg6_test_' + randomBytes(10).toString('hex');
    t.after(() => admin.end());
    const [[server]] = await admin.query('SELECT @@datadir AS dir, @@skip_networking AS isolated');
    assert.ok(server.isolated);
    assert.equal(server.dir.replace(/^\/private/, '').replace(/\/$/, ''), socketPath.replace(/mysql\.sock$/, 'data'));
    await admin.query('CREATE DATABASE ' + name);
    const db = new Sequelize(name, 'root', '', { logging: false, dialect: 'mysql', dialectOptions: { socketPath } });
    t.after(async () => {
        await db.close();
        const cleanup = await mysql.createConnection({ user: 'root', socketPath });
        try { await cleanup.query('DROP DATABASE ' + name); } finally { await cleanup.end(); }
    });
    const q = db.getQueryInterface();
    const key = { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true };
    await q.createTable('orders', { id: key });
    const Payment = db.define('Payment', {
        id: key, order_id: D.BIGINT.UNSIGNED, payment_method: D.STRING, payment_status: D.STRING, amount: D.DECIMAL(15, 2)
    }, { tableName: 'payments', timestamps: false });
    await Payment.sync();
    await q.bulkInsert('orders', [{ id: 1 }]);
    const models = { sequelize: db, Payment };
    for (const model of ['GatewayPaymentAttempt','GatewayRefund','GatewayWebhookEvent']) {
        models[model] = require('../models/' + model)(db, D);
    }
    const sandbox = gatewayLifecycle(models, { provider: 'payable', environment: 'sandbox' });
    const live = gatewayLifecycle(models, { provider: 'payable', environment: 'live' });
    function payment(amount = '10.00', method = 'card') {
        return Payment.create({ order_id: 1, amount, payment_method: method, payment_status: 'unpaid' });
    }
    const attempt = (p, service = sandbox) => service.createAttempt({ paymentId: p.id, merchantInvoiceRef: randomUUID() });
    const evidence = (a, id) => ({
        amount: a.expected_amount,
        currency: 'LKR',
        merchantInvoiceRef: a.merchant_invoice_ref,
        providerOrderId: 'order-' + a.merchant_invoice_ref,
        providerTransactionId: id
    });
    async function confirmed(amount = '10.00') {
        const a = await attempt(await payment(amount));
        await sandbox.advanceAttempt(a.id, 'session_requested');
        return sandbox.reconcileAttempt(a.id, 'confirmed', evidence(a, randomUUID()));
    }

    await t.test('migration upgrades, resumes partial DDL, rolls back and upgrades again', async () => {
        await migration.up(q);
        await require('../migrations/20261211120000-add-gateway-attempt-provenance').up(q);
        await require('../migrations/20261216190000-add-payable-session-persistence').up(q);
        await db.query('DROP TABLE gateway_webhook_events');
        await migration.up(q);
        await require('../migrations/20261211120000-add-gateway-attempt-provenance').up(q);
        await require('../migrations/20261216190000-add-payable-session-persistence').up(q);
        assert.equal((await q.showAllTables()).length, 5);
        await migration.down(q);
        assert.deepEqual((await q.showAllTables()).sort(), ['orders','payments']);
        await migration.up(q);
        await require('../migrations/20261211120000-add-gateway-attempt-provenance').up(q);
        await require('../migrations/20261216190000-add-payable-session-persistence').up(q);
        const [rows] = await db.query('SELECT id FROM orders');
        assert.equal(rows.length, 1);
    });
    await t.test('payment lock and unique slot serialize competing attempts and isolate environments', async () => {
        const p = await payment();
        const results = await Promise.allSettled([attempt(p), attempt(p)]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        assert.ok(results.find(r => r.status === 'rejected').reason instanceof UniqueConstraintError);
        const a = results.find(r => r.status === 'fulfilled').value;
        await attempt(p, live);
        await assert.rejects(live.advanceAttempt(a.id, 'session_requested'), /scope/);
        await assert.rejects(attempt(await payment('10.00', 'cash')), /Ineligible/);
        await sandbox.advanceAttempt(a.id, 'cancelled');
        await attempt(p);
    });
    await t.test('gateway provider and payment method must match', async () => {
        for (const provider of ['koko', 'mintpay', 'unknown']) {
            assert.throws(
                () => gatewayLifecycle(models, {
                    provider,
                    environment: 'sandbox'
                }),
                /Unsupported gateway provider/
            );
        }

        for (const method of [
            'cash', 'online', 'koko', 'mintpay',
            'bank_transfer', 'wallet', 'cheque', 'other'
        ]) {
            const p = await payment('10.00', method);

            await assert.rejects(
                attempt(p),
                /Ineligible gateway payment/
            );

            assert.equal(
                await models.GatewayPaymentAttempt.count({
                    where: { payment_id: p.id }
                }),
                0
            );
        }

        const valid = await attempt(await payment());
        assert.equal(valid.provider, 'payable');
        assert.equal(valid.status, 'created');
    });

    await t.test('unknown blocks redispatch, new attempts and local cancellation until reconciliation', async () => {
        const p = await payment();
        const a = await attempt(p);
        await assert.rejects(sandbox.advanceAttempt(a.id, 'awaiting_payment'), /transition/);
        await sandbox.advanceAttempt(a.id, 'session_requested');
        await assert.rejects(sandbox.advanceAttempt(a.id, 'unknown', { errorCode: 'private provider text' }), /sanitized/);
        await sandbox.advanceAttempt(a.id, 'unknown', { errorCode: 'TIMEOUT' });
        await assert.rejects(attempt(p), UniqueConstraintError);
        for (const next of ['session_requested','awaiting_payment','cancelled']) {
            await assert.rejects(sandbox.advanceAttempt(a.id, next), /reconciliation/);
        }
        const waiting = await sandbox.reconcileAttempt(a.id, 'awaiting_payment', { providerOrderId: 'oid',
            verifiedSessionExpiresAt: new Date('2030-01-01T00:00:00Z') });
        assert.ok(waiting.last_reconciled_at && waiting.session_expires_at);
        await sandbox.reconcileAttempt(a.id, 'expired');
        await attempt(p);
        assert.equal((await p.reload()).payment_status, 'unpaid');
    });
    await t.test('confirmation is exact, idempotent and terminal; transaction identifiers are scoped', async () => {
        const p = await payment('9999999999999.99');
        const a = await attempt(p);
        const proof = evidence(a, 'same-provider-tx');
        await sandbox.advanceAttempt(a.id, 'session_requested');
        await sandbox.advanceAttempt(a.id, 'awaiting_payment');
        for (const bad of [{ amount: '9999999999999.98' }, { amount: 10 }, { currency: 'USD' }, { merchantInvoiceRef: 'wrong' }]) {
            await assert.rejects(sandbox.reconcileAttempt(a.id, 'confirmed', { ...proof, ...bad }));
        }
        const results = await Promise.all([1,2].map(() => sandbox.reconcileAttempt(a.id, 'confirmed', proof)));
        assert.ok(results.every(r => r.status === 'confirmed'));
        await assert.rejects(sandbox.reconcileAttempt(a.id, 'confirmed', { ...proof, providerTransactionId: 'different' }));
        await assert.rejects(sandbox.reconcileAttempt(a.id, 'failed'), /transition/);
        await assert.rejects(attempt(p), UniqueConstraintError);
        const other = await attempt(await payment());
        await sandbox.advanceAttempt(other.id, 'session_requested');
        await assert.rejects(sandbox.reconcileAttempt(other.id, 'confirmed', evidence(other, proof.providerTransactionId)), UniqueConstraintError);
        assert.equal((await other.reload()).status, 'session_requested');
        await sandbox.reconcileAttempt(other.id, 'failed');
        const l = await attempt(p, live);
        await live.advanceAttempt(l.id, 'session_requested');
        await live.reconcileAttempt(l.id, 'confirmed', evidence(l, proof.providerTransactionId));
    });
    await t.test('confirmation requires both provider identifiers', async () => {
        const p = await payment();
        const a = await attempt(p);

        await sandbox.advanceAttempt(
            a.id,
            'session_requested'
        );

        const proof = evidence(a, randomUUID());

        for (const invalid of [
            { providerOrderId: undefined },
            { providerOrderId: null },
            { providerOrderId: '' },
            { providerTransactionId: undefined },
            { providerTransactionId: null },
            { providerTransactionId: '' }
        ]) {
            await assert.rejects(
                sandbox.reconcileAttempt(
                    a.id,
                    'confirmed',
                    { ...proof, ...invalid }
                )
            );
        }

        assert.equal(
            (await a.reload()).status,
            'session_requested'
        );

        await sandbox.advanceAttempt(
            a.id,
            'awaiting_payment',
            { providerOrderId: proof.providerOrderId }
        );

        await assert.rejects(
            sandbox.reconcileAttempt(
                a.id,
                'confirmed',
                {
                    ...proof,
                    providerOrderId: 'conflicting-order'
                }
            ),
            /Conflicting provider reference/
        );

        const result = await sandbox.reconcileAttempt(
            a.id,
            'confirmed',
            proof
        );

        assert.equal(result.status, 'confirmed');
        assert.equal(
            result.provider_order_id,
            proof.providerOrderId
        );
        assert.equal(
            result.provider_transaction_id,
            proof.providerTransactionId
        );

        assert.equal(
            (await p.reload()).payment_status,
            'unpaid'
        );
    });

    await t.test('late successful payments require explicit reconciliation', async () => {
        for (const terminal of ['failed', 'cancelled', 'expired']) {
            const p = await payment();
            const a = await attempt(p);

            await sandbox.advanceAttempt(
                a.id,
                'session_requested'
            );

            await sandbox.reconcileAttempt(
                a.id,
                terminal
            );

            await assert.rejects(
                sandbox.reconcileAttempt(
                    a.id,
                    'confirmed',
                    evidence(a, randomUUID())
                ),
                {
                    code: 'LATE_PAYMENT_RECONCILIATION_REQUIRED'
                }
            );

            assert.equal(
                (await a.reload()).status,
                terminal
            );

            assert.equal(
                (await p.reload()).payment_status,
                'unpaid'
            );

            const late = await sandbox.recordVerifiedEvent({
                kind: 'payment',
                verifiedIdentity: randomUUID()
            });

            assert.equal(
                late.event.status,
                'needs_reconciliation'
            );
        }
    });

    await t.test('concurrent partial refunds, unknown reservations and full refunds respect the paid amount', async () => {
        const a = await confirmed('0.30');
        const request = (refundRef, amount) => sandbox.requestRefund(a.id, { refundRef, amount });
        const both = await Promise.allSettled([request('one','0.20'),request('two','0.20')]);
        assert.equal(both.filter(r => r.status === 'fulfilled').length, 1);
        assert.match(both.find(r => r.status === 'rejected').reason.message, /exceeds/);
        const ref = both.find(r => r.status === 'fulfilled').value.refund_ref;
        await sandbox.reconcileRefund(a.id, ref, 'unknown');
        await assert.rejects(request('over','0.11'), /exceeds/);
        await assert.rejects(live.requestRefund(a.id, { refundRef: 'bad', amount: '0.01' }), /scope/);
        await sandbox.reconcileRefund(a.id, ref, 'failed');
        const full = await request('full', '0.30');
        const proof = { amount: '0.3', currency: 'LKR', providerRefundTransactionId: 'refund-tx' };
        await assert.rejects(sandbox.reconcileRefund(a.id, full.refund_ref, 'completed', { ...proof, amount: '0.31' }));
        await sandbox.reconcileRefund(a.id, full.refund_ref, 'completed', proof);
        await sandbox.reconcileRefund(a.id, full.refund_ref, 'completed', proof);
        await assert.rejects(sandbox.reconcileRefund(a.id, full.refund_ref, 'cancelled'));
        await assert.rejects(request('over','0.01'), /exceeds/);
        const other = await confirmed('0.30');
        for (const [id, amount] of [['part1','0.10'],['part2','0.20']]) {
            await sandbox.requestRefund(other.id, { refundRef: id, amount });
            await sandbox.reconcileRefund(other.id, id, 'completed', { ...proof, amount, providerRefundTransactionId: id });
        }
        await assert.rejects(sandbox.requestRefund(other.id, { refundRef: 'overflow', amount: '0.01' }));
    });
    await t.test('late successful refunds require explicit reconciliation', async () => {
        for (const terminal of ['failed', 'cancelled']) {
            const a = await confirmed('10.00');

            const refund = await sandbox.requestRefund(
                a.id,
                {
                    refundRef: randomUUID(),
                    amount: '10.00'
                }
            );

            await sandbox.reconcileRefund(
                a.id,
                refund.refund_ref,
                terminal
            );

            const replacement = await sandbox.requestRefund(
                a.id,
                {
                    refundRef: randomUUID(),
                    amount: '10.00'
                }
            );

            await assert.rejects(
                sandbox.reconcileRefund(
                    a.id,
                    refund.refund_ref,
                    'completed',
                    {
                        amount: '10.00',
                        currency: 'LKR',
                        providerRefundTransactionId: randomUUID()
                    }
                ),
                {
                    code: 'LATE_REFUND_RECONCILIATION_REQUIRED'
                }
            );

            await refund.reload();

            assert.equal(refund.status, terminal);
            assert.equal(
                refund.provider_refund_transaction_id,
                null
            );

            assert.equal(
                (await replacement.reload()).status,
                'pending'
            );

            const notice = await sandbox.recordVerifiedEvent({
                kind: 'refund',
                verifiedIdentity: randomUUID()
            });

            assert.equal(
                notice.event.status,
                'needs_reconciliation'
            );

            await assert.rejects(
                sandbox.requestRefund(a.id, {
                    refundRef: randomUUID(),
                    amount: '0.01'
                }),
                /exceeds/
            );
        }
    });

    await t.test('database rejects cross-scope links, duplicate references and nonpositive amounts', async () => {
        const p = await payment();
        const a = await attempt(p);
        const other = await payment();
        await assert.rejects(sandbox.createAttempt({ paymentId: other.id, merchantInvoiceRef: a.merchant_invoice_ref }), UniqueConstraintError);
        const data = { attempt_id: a.id, provider: 'payable', environment: 'live', refund_ref: 'fk-check',
            amount: '1.00', status: 'pending' };
        await assert.rejects(models.GatewayRefund.create(data), { name: 'SequelizeForeignKeyConstraintError' });
        await assert.rejects(models.GatewayRefund.create({ ...data, environment: 'sandbox', amount: '0.00' }),
            err => {
                const cause = err.original || err.parent;
                return [
                    'ER_CHECK_CONSTRAINT_VIOLATED',
                    'ER_CONSTRAINT_FAILED'
                ].includes(cause?.code) ||
                    [3819, 4025].includes(cause?.errno);
            });
        await assert.rejects(p.destroy(), { name: 'SequelizeForeignKeyConstraintError' });
        const paid = await confirmed();
        for (const ref of ['first-ref','second-ref']) {
            await sandbox.requestRefund(paid.id, { refundRef: ref, amount: '1.00' });
        }
        const proof = { amount: '1.00', currency: 'LKR', providerRefundTransactionId: 'one-refund-tx' };
        await sandbox.reconcileRefund(paid.id, 'first-ref', 'completed', proof);
        await assert.rejects(sandbox.reconcileRefund(paid.id, 'second-ref', 'completed', proof), UniqueConstraintError);
        await assert.rejects(sandbox.requestRefund(paid.id, { refundRef: 'second-ref', amount: '1.00' }), UniqueConstraintError);
    });
    await t.test('early, duplicate and late verified notifications queue metadata only', async () => {
        const input = { kind: 'payment', verifiedIdentity: 'verified-notification', amount: '100000', status: 'paid' };
        const events = await Promise.all([1,2].map(() => sandbox.recordVerifiedEvent(input)));
        assert.deepEqual(events.map(e => e.created).sort(), [false,true]);
        const event = events[0].event;
        assert.equal(event.status, 'needs_reconciliation');
        assert.ok(!JSON.stringify(event).includes(input.verifiedIdentity));
        assert.ok(!Object.hasOwn(event.toJSON(), 'amount'));
        assert.ok((await live.recordVerifiedEvent(input)).created);
        const a = await attempt(await payment());
        await sandbox.reviewEvent(event.id, { attemptId: a.id });
        assert.equal((await a.reload()).status, 'created');
        await sandbox.advanceAttempt(a.id, 'cancelled');
        const late = await sandbox.recordVerifiedEvent({ ...input, verifiedIdentity: 'late' });
        await sandbox.reviewEvent(late.event.id, { attemptId: a.id });
        assert.equal((await a.reload()).status, 'cancelled');
        const other = await confirmed();
        await assert.rejects(sandbox.reviewEvent(event.id, { attemptId: other.id }), /Conflicting/);
        const refund = await sandbox.requestRefund(other.id, { refundRef: 'queued', amount: '1.00' });
        const notice = await sandbox.recordVerifiedEvent({ kind: 'refund', verifiedIdentity: 'refund-notice' });
        await sandbox.reviewEvent(notice.event.id, { attemptId: other.id, refundRef: 'queued' });
        assert.equal((await refund.reload()).status, 'pending');
    });
});
