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

    const storage = await fs.mkdtemp(
        path.join(path.dirname(socketPath), 'uploads-')
    );

    process.env.UPLOAD_ROOT = storage;
    process.env.FILE_BASE_URL = 'https://api.southwest.lk';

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
        await fs.rm(storage, {recursive:true, force:true});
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

    const imageEndpoint =
        '/api/merchant/variants/' + fixtures[0].variantId;

    await t.test('variant image endpoints require authentication', async () => {
        assert.equal(
            (await request(imageEndpoint + '/images')).status,
            401
        );

        assert.equal(
            (await request(imageEndpoint + '/image', 'PUT', {
                imageId: null,
                confirmed: true
            })).status,
            401
        );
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

    await require(
        '../src/migrations/20261223170000-create-variant-image-assignments'
    ).up(q);

    const imageWrite = (imageId, confirmed = true) =>
        request(imageEndpoint + '/image', 'PUT', {
            imageId,
            confirmed
        });

    const assignmentCount = () => db.sequelize.query(
        'SELECT COUNT(*) AS total FROM item_variant_image_assignments'
    ).then(([[row]]) => Number(row.total));

    const imageAuditCount = () => db.AuditLog.count({
        where: {action: 'VARIANT_IMAGE_ASSIGNMENT'}
    });

    await t.test('disabled image feature prevents access and writes', async () => {
        process.env.MERCHANT_VARIANT_IMAGES_ENABLED = 'false';

        assert.equal(
            (await request(imageEndpoint + '/images')).status,
            403
        );

        assert.equal((await imageWrite(null)).status, 403);
        assert.equal(await assignmentCount(), 0);
    });

    process.env.MERCHANT_VARIANT_IMAGES_ENABLED = 'true';

    await t.test('image assignments require product update permission', async () => {
        await role.removePermission(permission);

        try {
            assert.equal(
                (await request(imageEndpoint + '/images')).status,
                403
            );

            assert.equal((await imageWrite(null)).status, 403);
        } finally {
            await role.addPermissions([permission]);
        }
    });

    await t.test('empty image gallery returns no verified assignment', async () => {
        const result = await request(imageEndpoint + '/images');

        assert.equal(result.status, 200);
        assert.equal(result.data.assignedImageId, null);
        assert.equal(result.data.suggestedImageId, null);
        assert.deepEqual(result.data.images, []);
    });

    await t.test('unconfirmed image changes rejected', async () => {
        assert.equal((await imageWrite(null, false)).status, 400);
        assert.equal(await assignmentCount(), 0);
    });

    await t.test('nonexistent image rejected', async () => {
        assert.equal((await imageWrite('999999')).status, 409);
        assert.equal(await assignmentCount(), 0);
        assert.equal(await imageAuditCount(), 0);
    });

    const fixtureVariant = await db.ItemVariant.findByPk(
        fixtures[0].variantId
    );

    const otherVariant = await db.ItemVariant.findByPk(
        fixtures[1].variantId
    );

    const otherImage = await db.ItemImage.create({
        item_id: otherVariant.item_id,
        file_name: 'fixture.webp',
        file_path: 'items/images/fixture.webp',
        is_active: true
    });

    await t.test('cross-product image assignment rejected', async () => {
        assert.equal(
            (await imageWrite(String(otherImage.id))).status,
            409
        );

        assert.equal(await assignmentCount(), 0);
    });

    const inactiveImage = await db.ItemImage.create({
        item_id: fixtureVariant.item_id,
        file_name: 'inactive.webp',
        file_path: 'items/images/inactive.webp',
        is_active: false
    });

    await t.test('inactive image assignment rejected', async () => {
        assert.equal(
            (await imageWrite(String(inactiveImage.id))).status,
            409
        );

        assert.equal(await assignmentCount(), 0);
    });

    const missingImage = await db.ItemImage.create({
        item_id: fixtureVariant.item_id,
        file_name: randomUUID() + '.webp',
        file_path: 'items/images/' + randomUUID() + '.webp',
        is_active: true
    });

    await t.test('missing physical image rejected', async () => {
        assert.equal(
            (await imageWrite(String(missingImage.id))).status,
            409
        );

        assert.equal(await assignmentCount(), 0);
    });

    await t.test('assignment removal and audit logging', async () => {
        await db.sequelize.query(`
            INSERT INTO item_variant_image_assignments
                (variant_id,image_id,verified_by,verified_at)
            VALUES (?,?,?,UTC_TIMESTAMP())
        `, {
            replacements: [
                fixtureVariant.id,
                missingImage.id,
                user.id
            ]
        });

        assert.equal(await assignmentCount(), 1);
        assert.equal((await imageWrite(null)).status, 200);
        assert.equal(await assignmentCount(), 0);
        assert.equal(await imageAuditCount(), 1);
    });

    const imageDirectory = path.join(storage, 'items', 'images');

    await fs.mkdir(imageDirectory, {recursive:true});

    async function createPhysicalImage(color) {
        const filename = randomUUID() + '.webp';

        await require('sharp')({
            create: {
                width: 64,
                height: 64,
                channels: 3,
                background: color
            }
        }).webp().toFile(path.join(imageDirectory, filename));

        return db.ItemImage.create({
            item_id: fixtureVariant.item_id,
            file_name: filename,
            file_path: 'items/images/' + filename,
            is_active: true
        });
    }

    const firstImage = await createPhysicalImage('#ff0000');
    const secondImage = await createPhysicalImage('#0000ff');

    await t.test('real WebP files appear in image gallery', async () => {
        const result = await request(imageEndpoint + '/images');

        assert.equal(result.status, 200);

        const ids = result.data.images.map(image => String(image.id));

        assert.ok(ids.includes(String(firstImage.id)));
        assert.ok(ids.includes(String(secondImage.id)));
        assert.ok(!ids.includes(String(missingImage.id)));
        assert.ok(!ids.includes(String(inactiveImage.id)));
    });

    await t.test('successful physical image assignment', async () => {
        const before = await imageAuditCount();

        const result = await imageWrite(String(firstImage.id));

        assert.equal(result.status, 200, JSON.stringify(result));
        assert.equal(await assignmentCount(), 1);
        assert.equal(await imageAuditCount(), before + 1);

        const gallery = await request(imageEndpoint + '/images');

        assert.equal(
            String(gallery.data.assignedImageId),
            String(firstImage.id)
        );
    });

    await t.test('verified image can be replaced', async () => {
        const before = await imageAuditCount();

        const result = await imageWrite(String(secondImage.id));

        assert.equal(result.status, 200);
        assert.equal(await assignmentCount(), 1);
        assert.equal(await imageAuditCount(), before + 1);

        const gallery = await request(imageEndpoint + '/images');

        assert.equal(
            String(gallery.data.assignedImageId),
            String(secondImage.id)
        );
    });

    const publicItem = await db.Item.findByPk(fixtureVariant.item_id);

    await db.ItemPrice.create({
        item_id: fixtureVariant.item_id,
        variant_id: fixtureVariant.id,
        price_type: 'selling',
        price: 1000
    });

    const publicApp = express();

    publicApp.use(
        '/api/store/products',
        require('../src/routes/storeProductRoutes')
    );

    const publicServer = publicApp.listen(0, '127.0.0.1');

    await new Promise(resolve =>
        publicServer.once('listening', resolve)
    );

    t.after(async () => {
        publicServer.closeAllConnections();
        await new Promise(resolve => publicServer.close(resolve));
    });

    async function publicVariant() {
        const response = await fetch(
            'http://127.0.0.1:' +
            publicServer.address().port +
            '/api/store/products/' +
            String(publicItem.id) +
            '/variants'
        );

        const body = await response.json();

        assert.equal(response.status, 200, JSON.stringify(body));

        const variants = Array.isArray(body)
            ? body
            : body.data || body.variants;

        assert.ok(Array.isArray(variants), JSON.stringify(body));

        const variant = variants.find(row =>
            String(row.id) === String(fixtureVariant.id)
        );

        assert.ok(variant);

        return variant;
    }

    await t.test('public API exposes verified image ID only', async () => {
        const variant = await publicVariant();

        assert.equal(
            String(variant.verified_image_id),
            String(secondImage.id)
        );

        assert.equal(variant.verified_by, undefined);
        assert.equal(variant.verified_at, undefined);
    });

    await t.test('disabled image feature hides public assignment', async () => {
        process.env.MERCHANT_VARIANT_IMAGES_ENABLED = 'false';

        try {
            const variant = await publicVariant();
            assert.equal(variant.verified_image_id, null);
        } finally {
            process.env.MERCHANT_VARIANT_IMAGES_ENABLED = 'true';
        }
    });

    await t.test('inactive assigned image hidden from public API', async () => {
        await secondImage.update({is_active:false});

        try {
            const variant = await publicVariant();
            assert.equal(variant.verified_image_id, null);
        } finally {
            await secondImage.update({is_active:true});
        }
    });

    await t.test('image assignment rolls back when audit insertion fails', async () => {
        const before = await imageAuditCount();

        const initial = await request(imageEndpoint + '/images');

        assert.equal(initial.status, 200);
        assert.equal(
            String(initial.data.assignedImageId),
            String(secondImage.id)
        );

        const table = db.sequelize
            .getQueryInterface()
            .queryGenerator
            .quoteTable(db.AuditLog.getTableName());

        await db.sequelize.query(`
            CREATE TRIGGER fixture_image_audit_failure
            BEFORE INSERT ON ${table}
            FOR EACH ROW
            SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'Intentional test audit failure'
        `);

        try {
            const result = await imageWrite(String(firstImage.id));

            assert.ok(
                result.status >= 500 && result.status < 600,
                JSON.stringify(result)
            );

            assert.equal(await assignmentCount(), 1);
            assert.equal(await imageAuditCount(), before);

            const gallery = await request(imageEndpoint + '/images');

            assert.equal(
                String(gallery.data.assignedImageId),
                String(secondImage.id)
            );

            const variant = await publicVariant();

            assert.equal(
                String(variant.verified_image_id),
                String(secondImage.id)
            );
        } finally {
            await db.sequelize.query(
                'DROP TRIGGER IF EXISTS fixture_image_audit_failure'
            );
        }
    });

    await t.test('verified assignment removal updates public API', async () => {
        assert.equal((await imageWrite(null)).status, 200);
        assert.equal(await assignmentCount(), 0);

        const variant = await publicVariant();

        assert.equal(variant.verified_image_id, null);
    });

    const invalidationMigration = require(
        '../src/migrations/20261223180000-invalidate-stale-variant-images'
    );

    await invalidationMigration.up(q);

    async function verifyFirstImage() {
        const result = await imageWrite(String(firstImage.id));

        assert.equal(result.status, 200, JSON.stringify(result));
        assert.equal(await assignmentCount(), 1);
    }

    await t.test('price changes retain verified image', async () => {
        await verifyFirstImage();

        await db.ItemPrice.update(
            {price: 1200},
            {where: {variant_id: fixtureVariant.id}}
        );

        assert.equal(await assignmentCount(), 1);
    });

    await t.test('variant name changes invalidate image', async () => {
        await verifyFirstImage();

        const original = fixtureVariant.variant_name;

        await fixtureVariant.update({
            variant_name: 'Updated fixture variant'
        });

        assert.equal(await assignmentCount(), 0);
        assert.equal((await publicVariant()).verified_image_id, null);

        await fixtureVariant.update({variant_name: original});
    });

    await t.test('variant attribute changes invalidate image', async () => {
        await verifyFirstImage();

        const original = fixtureVariant.attributes;

        await fixtureVariant.update({
            attributes: {color: 'Red'}
        });

        assert.equal(await assignmentCount(), 0);

        await fixtureVariant.update({attributes: original});
    });

    await t.test('image replacement invalidates assignment', async () => {
        await verifyFirstImage();

        const original = firstImage.file_path;

        await firstImage.update({
            file_path: secondImage.file_path
        });

        assert.equal(await assignmentCount(), 0);

        await firstImage.update({file_path: original});
    });

    await t.test('image deactivation permanently invalidates assignment', async () => {
        await verifyFirstImage();

        await firstImage.update({is_active:false});

        assert.equal(await assignmentCount(), 0);

        await firstImage.update({is_active:true});

        assert.equal(await assignmentCount(), 0);
        assert.equal((await publicVariant()).verified_image_id, null);
    });

    const fixtureColor = await db.ItemColor.create({
        item_id: fixtureVariant.item_id,
        color_name: 'Fixture Red',
        hex_code: '#FF0000'
    });

    let colorLink;

    await t.test('adding a variant colour invalidates image', async () => {
        await verifyFirstImage();

        colorLink = await db.ItemVariantColor.create({
            variant_id: fixtureVariant.id,
            color_id: fixtureColor.id
        });

        assert.equal(await assignmentCount(), 0);
    });

    await t.test('shared colour name changes invalidate image', async () => {
        await verifyFirstImage();

        await fixtureColor.update({
            color_name: 'Fixture Blue'
        });

        assert.equal(await assignmentCount(), 0);
    });

    await t.test('shared colour hex changes invalidate image', async () => {
        await verifyFirstImage();

        await fixtureColor.update({
            hex_code: '#0000FF'
        });

        assert.equal(await assignmentCount(), 0);
    });

    await t.test('removing variant colour invalidates image', async () => {
        await verifyFirstImage();

        await colorLink.destroy();

        assert.equal(await assignmentCount(), 0);
    });

    await t.test('deleting shared colour invalidates image', async () => {
        await db.ItemVariantColor.create({
            variant_id: fixtureVariant.id,
            color_id: fixtureColor.id
        });

        await verifyFirstImage();

        await fixtureColor.destroy();

        assert.equal(await assignmentCount(), 0);
        assert.equal((await publicVariant()).verified_image_id, null);
    });

    await t.test('invalidation migration supports rollback and reapplication', async () => {
        await invalidationMigration.down(q);

        const [removed] = await db.sequelize.query(`
            SELECT TRIGGER_NAME
            FROM information_schema.TRIGGERS
            WHERE TRIGGER_SCHEMA = DATABASE()
            AND TRIGGER_NAME LIKE 'sw_variant_image_invalidate_%'
        `);

        assert.equal(removed.length, 0);

        await invalidationMigration.up(q);
        await invalidationMigration.up(q);

        const [installed] = await db.sequelize.query(`
            SELECT TRIGGER_NAME
            FROM information_schema.TRIGGERS
            WHERE TRIGGER_SCHEMA = DATABASE()
            AND TRIGGER_NAME LIKE 'sw_variant_image_invalidate_%'
        `);

        assert.equal(installed.length, 7);
    });

    process.env.MERCHANT_VARIANT_IMAGES_ENABLED = 'false';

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
