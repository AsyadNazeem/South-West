'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { randomUUID } = require('node:crypto');
const migration = require('../migrations/20261220120000-create-meta-purchase-outbox');
const { QueryTypes } = require('sequelize');
const { drain, enqueuePurchase, changeGrant } = require('../services/metaPurchase');

test('Meta outbox leases, consent, payment eligibility and retry on disposable MySQL', {
    skip: !process.env.PG6_TEST_SOCKET
}, async () => {
    assert.equal(process.env.GATEWAY_DISPOSABLE_TEST_RUNNER, 'true');
    assert.equal(process.env.NODE_ENV, 'test');
    assert.match(process.env.PG6_TEST_DATABASE, /^pg6_test_[a-f0-9]+$/);
    const socketPath = process.env.PG6_TEST_SOCKET;
    assert.match(socketPath, /^\/(?:private\/)?tmp\/sw-pg6-db\.[A-Za-z0-9]+\/mysql\.sock$/);
    const connection = await mysql.createConnection({ socketPath, user: 'root' });
    const name = process.env.PG6_TEST_DATABASE + '_meta';
    try {
        const [[identity]] = await connection.query('SELECT @@socket AS socket, @@skip_networking AS isolated');
        assert.equal(identity.socket, socketPath);
        assert.equal(Number(identity.isolated), 1);
        await connection.query('CREATE DATABASE ??', [name]);
        try {
            await connection.query('USE ??', [name]);
            const db = { async query(sql, options) {
                const args = options?.replacements || {};
                const params = [];
                const statement = sql.replace(/:(\w+)/g, (_, key) => {
                    params.push(args[key]);
                    return '?';
                });
                const [result] = await connection.query(statement, params);
                return options?.type === QueryTypes.INSERT ? [result.insertId, result.affectedRows] : result;
            } };
            await migration.up({ sequelize: db });
            await connection.query("CREATE TABLE orders (id BIGINT PRIMARY KEY, status VARCHAR(32), payment_status VARCHAR(32))");
            await connection.query("CREATE TABLE payments (id BIGINT PRIMARY KEY, order_id BIGINT, payment_status VARCHAR(32), payment_method VARCHAR(32), payment_date DATETIME)");
            await connection.query("CREATE TABLE gateway_payment_attempts (payment_id BIGINT, order_id BIGINT, provider VARCHAR(32), environment VARCHAR(32), provenance VARCHAR(32), status VARCHAR(32))");
            await connection.query("INSERT INTO orders VALUES (1,'pending','unpaid'),(2,'pending','unpaid'),(3,'pending','unpaid'),(4,'pending','unpaid'),(5,'pending','refunded')");
            const grantId = (issued = Date.now()) => randomUUID().replace(/^(.{14})4/, (_match, prefix) => prefix + '8') + ':' + issued;
            const granted = grantId();
            const revoked = grantId();
            await connection.query('INSERT INTO meta_advertising_grants VALUES (?,NOW()+INTERVAL 1 HOUR,0),(?,NOW()+INTERVAL 1 HOUR,1)', [granted, revoked]);
            const env = { NODE_ENV: 'production', APP_ENV: 'production', META_CAPI_ENABLED: 'true',
                META_CAPI_MATCHING_POLICY: 'external_id_ua', META_CAPI_TRUSTED_PROXY_IP: '127.0.0.1', META_PIXEL_ID: '12345678',
                META_CAPI_ACCESS_TOKEN: 'fixture-token-never-sent', META_GRAPH_API_VERSION: 'v26.0',
                META_CAPI_EVENT_ID_SECRET: 'ab'.repeat(32) };
            const enqueue = (id, grant, method) => enqueuePurchase(db, {
                socket: { remoteAddress: '127.0.0.1' },
                get(header) { return { origin: 'https://southwest.lk', 'user-agent': 'Fixture', 'x-forwarded-for': '192.0.2.1', 'x-meta-advertising-grant': grant }[header]; }
            }, { id, total_amount: '90.00' }, method, [{ variantId: '17', quantity: 2, lineTotal: '80.00' }], null, env);
            const renewal = grantId(Date.now() - 25 * 60 * 60 * 1000);
            await connection.query('INSERT INTO meta_advertising_grants VALUES (?,NOW()+INTERVAL 1 MINUTE,0)', [renewal]);
            const renewed = await changeGrant(db, renewal, true);
            assert.ok(renewed > new Date(Date.now() + 23 * 60 * 60 * 1000));
            await Promise.all([changeGrant(db, renewal, false), changeGrant(db, renewal, true)]);
            assert.equal(await changeGrant(db, renewal, true), null);
            assert.equal(await enqueue(3, renewal, 'cash'), undefined);
            const expired = grantId(Date.now() - 25 * 60 * 60 * 1000);
            await connection.query('INSERT INTO meta_advertising_grants VALUES (?,NOW()-INTERVAL 1 SECOND,0)', [expired]);
            assert.equal(await changeGrant(db, expired, true), null);
            assert.equal(await enqueue(3, expired, 'cash'), undefined);
            const ids = [await enqueue(1, granted, 'cash'), await enqueue(2, granted, 'card')];
            assert.ok(ids.every(Boolean));
            assert.equal(await enqueue(1, granted, 'cash'), ids[0]);
            assert.equal(await enqueue(3, revoked, 'cash'), undefined);
            assert.equal(await enqueue(4, grantId(), 'cash'), undefined);
            assert.ok(await enqueue(5, granted, 'card'));
            const calls = [];
            let retry = true;
            const mock = async (_url, options) => {
                const [event] = JSON.parse(options.body).data;
                calls.push(event.event_id);
                if (retry) return new Response(null, { status: 429 });
                return Response.json({ events_received: 1 });
            };
            const config = { version: 'v26.0', pixel: '12345678', token: 'mock', matchingPolicy: 'external_id_ua' };
            await Promise.all([drain(db, config, mock), drain(db, config, mock)]);
            assert.deepEqual(calls, [ids[0]]);
            await connection.query("INSERT INTO payments VALUES (2,2,'paid','card',NOW())");
            await connection.query("INSERT INTO gateway_payment_attempts VALUES (2,2,'payable','live','live_provider','failed')");
            await connection.query("UPDATE orders SET payment_status='paid' WHERE id=2");
            await drain(db, config, mock);
            assert.deepEqual(calls, [ids[0]]);
            await connection.query("UPDATE gateway_payment_attempts SET status='confirmed' WHERE order_id=2");
            await connection.query('UPDATE meta_purchase_outbox SET next_at=NOW() WHERE order_id=1');
            retry = false;
            await Promise.all([drain(db, config, mock), drain(db, config, mock)]);
            assert.deepEqual(calls.slice(1).sort(), ids.slice(0, 2).sort());
            await drain(db, config, mock);
            assert.equal(calls.length, 3);
            await migration.down({ dropTable: table => connection.query('DROP TABLE ??', [table]) });
        } finally {
            await connection.query('DROP DATABASE ??', [name]);
        }
    } finally {
        await connection.end();
    }
});
