'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID, randomBytes} = require('node:crypto');
const mysql = require('mysql2/promise');
const express = require('express');

const {
    verifyDisposableLandingDatabase
} = require('./helpers/landingTestDatabase');

test('Merchant bulk approval HTTP and transaction integration', {
    skip: !process.env.SW_TEST_DB_SOCKET,
    timeout: 120000
}, async t => {
    await verifyDisposableLandingDatabase();

    const socketPath = process.env.SW_TEST_DB_SOCKET;
    const name = 'sw_approval_' + randomBytes(8).toString('hex');

    const admin = await mysql.createConnection({
        user: 'root',
        socketPath
    });

    await admin.query('CREATE DATABASE ' + name);

    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.MERCHANT_AUTOMATION_ENABLED = 'false';
    process.env.MERCHANT_SYNC_ENABLED = 'false';
    process.env.MERCHANT_SYNC_DRY_RUN = 'true';
    process.env.MERCHANT_CATALOGUE_R2_ENABLED = 'false';
    process.env.CATALOGUE_R2_ENABLED = 'false';
    process.env.MERCHANT_IDENTIFIER_APPROVAL_ENABLED = 'false';

    require('../src/config/sequelize-config').test = {
        database: name,
        dialect: 'mysql',
        username: 'root',
        password: '',
        logging: false,
        dialectOptions: {socketPath}
    };

    const db = require('../src/models');

    const queueFile = path.join(
        path.dirname(socketPath),
        'approval-test-' + randomUUID() + '.json'
    );

    let server;

    t.after(async () => {
        if (server) {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }

        await fs.unlink(queueFile).catch(() => {});
        await db.sequelize.close();
        await admin.query('DROP DATABASE ' + name);
        await admin.end();
    });

    await db.sequelize.sync();

    const q = db.sequelize.getQueryInterface();

    await require(
        '../src/migrations/20261204120000-create-product-url-history'
    ).up(q, require('sequelize').DataTypes);

    await require(
        '../src/migrations/20261205180000-create-merchant-review-and-sync'
    ).up(q);

    const password = randomBytes(18).toString('hex');

    const user = await db.User.create({
        email: 'merchant-approval@example.test',
        password_hash: await require('bcryptjs').hash(password, 4)
    });

    const role = await db.Role.create({
        name: 'Merchant approval fixture'
    });

    const permission = await db.Permission.create({
        name: 'products.update',
        module: 'products'
    });

    await user.addRole(role);
    await role.addPermissions([permission]);

    const brand = await db.Brand.create({
        name: 'LDNIO',
        code: 'FIX-LDNIO'
    });

    const queue = [];
    const fixtures = [];

    for (const model of [
        'SC10610', 'SC3319', 'SC4383',
        'SC3412', 'Z9', 'Z7', 'WL02'
    ]) {
        const productName = 'LDNIO ' + model + ' Charger';

        const item = await db.sequelize.transaction(
            transaction => db.Item.create({
                item_code: 'FIX-' + model,
                item_name: productName,
                brand_id: brand.id,
                public_id: randomUUID(),
                slug: 'fixture-' + model.toLowerCase()
            }, {transaction})
        );

        const variant = await db.ItemVariant.create({
            ...(model === 'WL02' ? {id: 53} : {}),
            item_id: item.id,
            variant_name: 'Standard',
            variant_sku: 'FIX-' + model
        });

        const id = String(variant.id);

        fixtures.push({
            variantId: id,
            productName,
            model
        });

        queue.push({
            variantId: id,
            offerId: 'sw-v-' + id,
            brand: 'LDNIO',
            productName,
            variantName: 'Standard',
            proposedMpn: model,
            manufacturerProductName: 'LDNIO ' + model,
            sourceUrl: 'https://www.ldnio.com/product/' +
                model.toLowerCase() + '.html',
            checkedAt: new Date().toISOString(),
            evidenceFingerprint: randomBytes(32).toString('hex'),
            approvalStatus: 'pending',
            automaticallyVerified: false
        });
    }

    await fs.writeFile(queueFile, JSON.stringify(queue), {
        mode: 0o600,
        flag: 'wx'
    });

    process.env.MERCHANT_IDENTIFIER_QUEUE_FILE = queueFile;

    // Use controlled eligibility fixtures but read actual
    // identifier reviews through the active MySQL transaction.
    const catalogueModule = require('../src/services/merchantCatalog');

    catalogueModule.merchantCatalog = async ({
        transaction
    } = {}) => {
        const [reviews] = await db.sequelize.query(
            'SELECT variant_id,gtin,mpn FROM merchant_variant_reviews',
            {transaction}
        );

        const existing = new Map(
            reviews.map(row => [String(row.variant_id), row])
        );

        return fixtures.map(fixture => {
            const prior = existing.get(fixture.variantId);

            return {
                offerId: 'sw-v-' + fixture.variantId,
                reasons: prior ? [] : [{
                    code: 'UNVERIFIED_IDENTIFIER',
                    classification: 'review'
                }],
                review: {
                    variant_id: fixture.variantId,
                    product_name: fixture.productName,
                    variant_name: 'Standard',
                    brand: 'LDNIO',
                    product_active: true,
                    variant_active: true,
                    identifier_review_present: Boolean(prior),
                    verified_identifiers: {
                        gtin: prior?.gtin || null,
                        mpn: prior?.mpn || null
                    }
                }
            };
        });
    };

    const app = express();

    app.use(express.json());
    app.use('/api/auth', require('../src/routes/authRoutes'));
    app.use('/api/merchant', require('../src/routes/merchantRoutes'));

    server = await new Promise(resolve => {
        const instance = app.listen(
            0, '127.0.0.1', () => resolve(instance)
        );
    });

    const base = 'http://127.0.0.1:' + server.address().port;

    let token;

    async function request(url, method = 'GET', body) {
        const response = await fetch(base + url, {
            method,
            headers: {
                'content-type': 'application/json',
                ...(token ? {
                    authorization: 'Bearer ' + token
                } : {})
            },
            body: body === undefined
                ? undefined
                : JSON.stringify(body)
        });

        const raw = await response.text();
        let data;

        try {
            data = JSON.parse(raw);
        } catch {
            data = raw;
        }

        return {status: response.status, data};
    }

    const endpoint = '/api/merchant/identifiers/approve';
    const queueEndpoint = '/api/merchant/identifiers/queue';

    const selection = index => ({
        variantId: queue[index].variantId,
        evidenceFingerprint: queue[index].evidenceFingerprint,
        confirmed: true,
        specificationsConfirmed: true
    });

    const approve = (...indices) => request(endpoint, 'POST', {
        selections: indices.map(selection)
    });

    async function reviewCount() {
        const [[row]] = await db.sequelize.query(
            'SELECT COUNT(*) AS total FROM merchant_variant_reviews'
        );
        return Number(row.total);
    }

    const auditCount = () => db.AuditLog.count({
        where: {action: 'MERCHANT_IDENTIFIER_REVIEW'}
    });

    await t.test('unauthenticated requests rejected', async () => {
        assert.equal((await request(queueEndpoint)).status, 401);
        assert.equal((await approve(0)).status, 401);
    });

    const login = await request('/api/auth/login', 'POST', {
        email: user.email,
        password
    });

    assert.equal(login.status, 200);
    token = login.data.data?.token || login.data.token;
    assert.ok(token);

    await t.test('disabled feature prevents writes', async () => {
        const result = await request(queueEndpoint);

        assert.equal(result.status, 200);
        assert.equal(result.data.enabled, false);
        assert.equal((await approve(0)).status, 403);
        assert.equal(await reviewCount(), 0);
    });

    process.env.MERCHANT_IDENTIFIER_APPROVAL_ENABLED = 'true';

    await t.test('product update permission required', async () => {
        await role.removePermission(permission);

        try {
            assert.equal((await request(queueEndpoint)).status, 403);
            assert.equal((await approve(0)).status, 403);
            assert.equal(await reviewCount(), 0);
        } finally {
            await role.addPermissions([permission]);
        }
    });

    await t.test('private queue available to authorized user', async () => {
        const result = await request(queueEndpoint);

        assert.equal(result.status, 200);
        assert.equal(result.data.enabled, true);
        assert.equal(result.data.candidates.length, 7);
    });

    await t.test('outdated fingerprint rejected', async () => {
        const result = await request(endpoint, 'POST', {
            selections: [{
                ...selection(0),
                evidenceFingerprint: '0'.repeat(64)
            }]
        });

        assert.equal(result.status, 400);
        assert.equal(await reviewCount(), 0);
    });

    await t.test('unconfirmed candidate rejected', async () => {
        const result = await request(endpoint, 'POST', {
            selections: [{
                ...selection(0),
                confirmed: false
            }]
        });

        assert.equal(result.status, 400);
        assert.equal(await reviewCount(), 0);
    });

    await t.test('successful bulk approval and audit records', async () => {
        const result = await approve(0, 1);

        assert.equal(result.status, 200, JSON.stringify(result));
        assert.equal(result.data.count, 2);
        assert.equal(await reviewCount(), 2);
        assert.equal(await auditCount(), 2);

        const [rows] = await db.sequelize.query(
            'SELECT * FROM merchant_variant_reviews ORDER BY variant_id'
        );

        assert.deepEqual(
            rows.map(row => row.mpn),
            ['SC10610', 'SC3319']
        );

        assert.ok(rows.every(row =>
            String(row.reviewed_by) === String(user.id)
        ));

        assert.ok(rows.every(row =>
            row.evidence.includes('https://www.ldnio.com/product/')
        ));

        const resultQueue = await request(queueEndpoint);
        assert.equal(resultQueue.data.candidates.length, 5);
    });

    await t.test('existing reviews cannot be overwritten', async () => {
        assert.equal((await approve(0)).status, 409);
        assert.equal(await reviewCount(), 2);
        assert.equal(await auditCount(), 2);
    });

    await t.test('mixed valid and existing batch is atomic', async () => {
        assert.equal((await approve(2, 0)).status, 409);
        assert.equal(await reviewCount(), 2);
        assert.equal(await auditCount(), 2);
    });

    await t.test('concurrent approvals cannot duplicate records', async () => {
        const results = await Promise.all([
            approve(2),
            approve(2)
        ]);

        assert.deepEqual(
            results.map(row => row.status).sort(),
            [200, 409]
        );

        assert.equal(await reviewCount(), 3);
        assert.equal(await auditCount(), 3);
    });

    await t.test('database insertion failure rolls back entire batch', async () => {
        const id = Number(queue[4].variantId);

        assert.ok(Number.isSafeInteger(id));

        await db.sequelize.query(`
            CREATE TRIGGER fixture_review_failure
            BEFORE INSERT ON merchant_variant_reviews
            FOR EACH ROW
            BEGIN
                IF NEW.variant_id = ${id} THEN
                    SIGNAL SQLSTATE '45000'
                    SET MESSAGE_TEXT = 'Fixture insertion failure';
                END IF;
            END
        `);

        try {
            assert.equal((await approve(3, 4)).status, 503);
            assert.equal(await reviewCount(), 3);
            assert.equal(await auditCount(), 3);
        } finally {
            await db.sequelize.query(
                'DROP TRIGGER fixture_review_failure'
            );
        }
    });

    await t.test('audit failure rolls back identifier insertion', async () => {
        await db.sequelize.query(`
            CREATE TRIGGER fixture_audit_failure
            BEFORE INSERT ON audit_logs
            FOR EACH ROW
            SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Fixture audit failure'
        `);

        try {
            assert.equal((await approve(5)).status, 503);
            assert.equal(await reviewCount(), 3);
            assert.equal(await auditCount(), 3);
        } finally {
            await db.sequelize.query(
                'DROP TRIGGER fixture_audit_failure'
            );
        }
    });

    await t.test('successful retry after rollback', async () => {
        assert.equal((await approve(3, 4, 5)).status, 200);
        assert.equal(await reviewCount(), 6);
        assert.equal(await auditCount(), 6);
    });

    await t.test('additional specification confirmation enforced by API', async () => {
        assert.equal(queue[6].variantId, '53');

        const before = await reviewCount();
        const beforeAudit = await auditCount();

        for (const confirmed of [false, undefined]) {
            const result = await request(endpoint, 'POST', {
                selections: [{
                    ...selection(6),
                    specificationsConfirmed: confirmed
                }]
            });

            assert.equal(result.status, 400);
            assert.equal(await reviewCount(), before);
            assert.equal(await auditCount(), beforeAudit);
        }

        const result = await approve(6);

        assert.equal(result.status, 200);
        assert.equal(await reviewCount(), before + 1);
        assert.equal(await auditCount(), beforeAudit + 1);
    });

    await t.test('approval does not create Merchant submission records', async () => {
        const [[row]] = await db.sequelize.query(
            'SELECT COUNT(*) AS total FROM merchant_offer_sync'
        );

        assert.equal(Number(row.total), 0);
    });
});
