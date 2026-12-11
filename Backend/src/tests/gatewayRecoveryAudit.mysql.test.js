'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { Sequelize } = require('sequelize');
const { randomBytes } = require('node:crypto');
const paymentMigration = require('../migrations/20261210190000-create-gateway-payment-evidence');
const auditMigration = require('../migrations/20261211130000-create-gateway-recovery-audit');

test('gateway recovery audit schema upgrades and preserves records on rollback', {
    skip: !process.env.PG6_TEST_SOCKET
}, async t => {
    const socketPath = process.env.PG6_TEST_SOCKET;
    assert.match(socketPath, /^\/tmp\/sw-pg6-db\.[a-zA-Z0-9]+\/mysql\.sock$/);
    const admin = await mysql.createConnection({ user: 'root', socketPath });
    const [[server]] = await admin.query('SELECT @@datadir AS dir, @@skip_networking AS isolated');
    assert.equal(Number(server.isolated), 1);
    assert.equal(server.dir.replace(/^\/private/, '').replace(/\/$/, ''), socketPath.replace(/mysql\.sock$/, 'data'));
    const name = 'pg6_test_' + randomBytes(8).toString('hex');
    await admin.query('CREATE DATABASE ' + name);
    const db = new Sequelize(name, 'root', '', { dialect: 'mysql', dialectOptions: { socketPath }, logging: false });
    const cleanup = await mysql.createConnection({ user: 'root', socketPath });
    t.after(async () => {
        await db.close();
        try { await cleanup.query('DROP DATABASE ' + name); } finally { await cleanup.end(); await admin.end(); }
    });

    const q = db.getQueryInterface();
    await paymentMigration.up(q);
    await auditMigration.up(q);
    const [tables] = await db.query("SHOW TABLES LIKE 'gateway_payment_recovery_audit'");
    assert.equal(tables.length, 1);

    const digest = 'a'.repeat(64);
    await db.query(`INSERT INTO gateway_payment_evidence (
        provider, environment, event_digest, merchant_invoice_ref,
        provider_order_id, provider_transaction_id, signed_amount,
        currency, signed_status_code, signed_merchant_key, signed_check_value
    ) VALUES ('payable', 'sandbox', :digest, 'invoice', 'order', 'transaction', '1.00', 'LKR', '1', 'merchant', :signature)`, {
        replacements: { digest, signature: 'b'.repeat(128) }
    });
    await db.query(`INSERT INTO gateway_payment_recovery_audit
        (provider, environment, event_digest, admin_id, status, created_at, updated_at)
        VALUES ('payable', 'sandbox', :digest, 2, 'processing', NOW(3), NOW(3))`, { replacements: { digest } });
    await assert.rejects(auditMigration.down(q), /Preserve gateway recovery audit/);

    await db.query('DELETE FROM gateway_payment_recovery_audit');
    await auditMigration.down(q);
    await paymentMigration.down(q);
});
