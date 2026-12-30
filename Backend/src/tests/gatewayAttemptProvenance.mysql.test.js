'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { Sequelize, DataTypes } = require('sequelize');
const { randomBytes } = require('node:crypto');
const lifecycleMigration = require('../migrations/20261210180000-create-gateway-lifecycle');
const provenanceMigration = require('../migrations/20261211120000-add-gateway-attempt-provenance');

test('provenance migration safely upgrades existing attempts and rolls back on disposable MySQL', {
    skip: !process.env.PG6_TEST_SOCKET
}, async t => {
    const socketPath = process.env.PG6_TEST_SOCKET;
    assert.match(socketPath, /^\/tmp\/sw-pg6-db\.[A-Za-z0-9]+\/mysql\.sock$/);
    const admin = await mysql.createConnection({ user: 'root', socketPath });
    const name = 'pg6_test_' + randomBytes(8).toString('hex');
    await admin.query('CREATE DATABASE ' + name);
    const db = new Sequelize(name, 'root', '', {
        dialect: 'mysql', dialectOptions: { socketPath }, logging: false
    });
    t.after(async () => {
        await db.close();
        try { await admin.query('DROP DATABASE ' + name); } finally { await admin.end(); }
    });

    const q = db.getQueryInterface();
    await q.createTable('orders', {
        id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true }
    });
    const Payment = db.define('Payment', {
        id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        order_id: DataTypes.BIGINT.UNSIGNED,
        payment_method: DataTypes.STRING,
        payment_status: DataTypes.STRING,
        amount: DataTypes.DECIMAL(15, 2)
    }, { tableName: 'payments', timestamps: false });
    await Payment.sync();
    await q.bulkInsert('orders', [{ id: 1 }]);
    await Payment.create({ id: 1, order_id: 1, payment_method: 'card', payment_status: 'pending', amount: '10.00' });
    await lifecycleMigration.up(q);
    await db.query(`
        INSERT INTO gateway_payment_attempts (
            payment_id, order_id, provider, environment, merchant_invoice_ref,
            expected_amount, currency, status, created_at, updated_at
        ) VALUES (1, 1, 'payable', 'sandbox', 'legacy-invoice', '10.00', 'LKR', 'awaiting_payment', NOW(3), NOW(3))
    `);

    await provenanceMigration.up(q);
    const [rows] = await db.query('SELECT provenance FROM gateway_payment_attempts WHERE merchant_invoice_ref = \'legacy-invoice\'');
    assert.equal(rows[0].provenance, 'legacy_unknown');
    assert.equal(await Payment.count(), 1);
    const [orders] = await db.query('SELECT COUNT(*) AS count FROM orders');
    assert.equal(Number(orders[0].count), 1);

    await provenanceMigration.down(q);
    await provenanceMigration.up(q);
    const [afterUpgrade] = await db.query('SELECT provenance FROM gateway_payment_attempts WHERE merchant_invoice_ref = \'legacy-invoice\'');
    assert.equal(afterUpgrade[0].provenance, 'legacy_unknown');
    const directMigration = require('../migrations/20261215130000-add-payable-direct-attempt-provenance');
    await directMigration.up(q);
    await directMigration.down(q);
    await directMigration.up(q);
    await db.query(`INSERT INTO gateway_payment_attempts (payment_id, order_id, provider, environment, provenance,
        merchant_invoice_ref, expected_amount, currency, status, created_at, updated_at)
        VALUES (1, 1, 'payable', 'sandbox', 'payable_direct_sandbox', 'direct-fixture', '10.00', 'LKR', 'failed', NOW(3), NOW(3))`);
    const [provenance] = await db.query('SELECT provenance FROM gateway_payment_attempts ORDER BY id');
    assert.deepEqual(provenance.map(row => row.provenance), ['legacy_unknown', 'payable_direct_sandbox']);
    await assert.rejects(directMigration.down(q), /Preserve PAYable Direct API attempt provenance/);

});
