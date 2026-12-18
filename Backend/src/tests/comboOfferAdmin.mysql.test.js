'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const sharp = require('sharp');
const { DataTypes } = require('sequelize');

const socket = process.env.COMBO_TEST_SOCKET;
const database = process.env.COMBO_AUTHOR_DATABASE;

test('Combo Offer authoring APIs on a disposable MySQL instance', { skip: !socket || !database }, async t => {
    assert.equal(process.env.NODE_ENV, 'test');
    assert.match(socket, /^\/(?:private\/)?tmp\/sw-combo-db\.[A-Za-z0-9]+\/mysql\.sock$/);
    assert.match(database, /^sw_combo_test_[0-9a-f]{16}$/);
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.UPLOAD_ROOT = path.join(path.dirname(socket), 'authoring-uploads');
    const config = require('../config/sequelize-config');
    config.test = { database, username: 'root', password: '', dialect: 'mysql', logging: false, dialectOptions: { socketPath: socket } };
    const db = require('../models');
    const { sequelize } = db;
    const [[identity]] = await sequelize.query('SELECT DATABASE() AS db, @@skip_networking AS localOnly, @@socket AS socket');
    assert.equal(identity.db, database);
    assert.equal(Number(identity.localOnly), 1);
    assert.equal(identity.socket.replace(/^\/private/, ''), socket.replace(/^\/private/, ''));
    t.after(() => sequelize.close());

    const comboModels = Object.entries(db).filter(([name]) => name.startsWith('Combo')).map(([, model]) => model);
    for (const model of comboModels) sequelize.modelManager.removeModel(model);
    await sequelize.sync();
    for (const model of comboModels) sequelize.modelManager.addModel(model);
    const qi = sequelize.getQueryInterface();
    const positions = require('../migrations/20261217161000-allow-atomic-combo-component-reordering');
    const permissions = require('../migrations/20261217160000-add-combo-authoring-permissions');
    await require('../migrations/20261204120000-create-product-url-history').up(qi, DataTypes);
    await require('../migrations/20261217150000-create-combo-offers').up(qi);
    await positions.up(qi);
    await positions.down(qi);
    await positions.up(qi);
    await require('../migrations/20261217162000-add-combo-homepage-placement').up(qi);
    await require('../migrations/20261217163000-add-combo-variant-image').up(qi);
    await require('../migrations/20261217165000-add-combo-packaging-weight').up(qi);
    await permissions.up(qi);
    await permissions.down(qi);
    await permissions.up(qi);
    assert.equal(await db.RolePermission.count(), 0);

    const { generateToken } = require('../utils/jwt');
    const { hashSessionToken } = require('../services/authService');
    await db.Permission.bulkCreate([
        { name: 'inventory.view', module: 'inventory' }, { name: 'inventory.update', module: 'inventory' }
    ]);
    async function account(name, grants) {
        const user = await db.User.create({ email: `${name}@example.invalid`, password_hash: 'unused', email_verified_at: new Date() });
        const role = await db.Role.create({ name });
        await role.setPermissions(await db.Permission.findAll({ where: { name: grants } }));
        await user.addRole(role);
        const token = generateToken({ userId: user.id });
        await db.UserSession.create({ user_id: user.id, refresh_token_hash: hashSessionToken(token),
            expires_at: new Date(Date.now() + 3600000) });
        return { user, token };
    }
    const definitions = require('../config/comboOfferPermissions');
    const granted = await account('author', [...definitions.map(row => row.name), 'inventory.view', 'inventory.update']);
    const viewer = await account('viewer', ['combo_offers.view', 'combo_offers.allocate_stock']);
    const outsider = await account('outsider', []);
    const systemAdmin = await account('Admin', ['inventory.view']);
    const adminDraftGrants = require('../migrations/20261217171000-grant-admin-combo-draft-permissions');
    await adminDraftGrants.up(qi);
    await adminDraftGrants.up(qi);

    const app = express();
    app.use(express.json());
    app.use('/api/admin/combo-offers', require('../routes/comboOfferRoutes'));
    const browserDist = process.env.COMBO_ADMIN_DIST;
    app.use('/api/auth', require('../routes/authRoutes'));
    if (browserDist) {
        const directory = path.resolve(browserDist);
        assert.match(directory, /^\/(?:private\/)?tmp\/sw-phase6-admin\.[A-Za-z0-9]+$/);
        app.use(express.static(directory, { index: false }));
        app.get(['/admin', '/admin/{*page}', '/login'], (_req, res) => res.sendFile(path.join(directory, 'index.html')));
    }
    const server = await new Promise((resolve, reject) => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
        instance.on('error', reject);
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}/api/admin/combo-offers`;
    async function call(method, suffix, payload, account = granted, expected = 200) {
        const multipart = payload instanceof FormData;
        const headers = {
            ...(account ? { Authorization: `Bearer ${account.token}` } : {}),
            ...(payload !== undefined && !multipart ? { 'Content-Type': 'application/json' } : {})
        };
        const response = await fetch(base + suffix, {
            method, headers, body: multipart ? payload : payload === undefined ? undefined : JSON.stringify(payload),
            signal: AbortSignal.timeout(15000)
        });
        if (response.headers.get('content-type')?.startsWith('image/')) {
            assert.equal(response.status, expected);
            assert.equal(response.headers.get('cache-control'), 'private, no-store');
            return Buffer.from(await response.arrayBuffer());
        }
        const result = await response.json();
        assert.equal(response.status, expected, JSON.stringify(result));
        return result;
    }

    async function product(sku, amount = 4000, { enabled = true, defaults = true, verified = true } = {}) {
        const item = await sequelize.transaction(transaction => db.Item.create({ item_code: sku, item_name: sku,
            public_id: randomUUID(), slug: sku.toLowerCase(), is_active: enabled, shipping_weight: '0.500',
            shipping_weight_unit: 'kg', shipping_weight_verified: verified }, { transaction }));
        const variant = await db.ItemVariant.create({ item_id: item.id, variant_sku: sku, variant_name: sku, is_default: defaults });
        if (amount !== null) await db.ItemPrice.create({
            item_id: item.id, variant_id: variant.id, currency: 'LKR', price_type: 'selling', price: amount
        });
        return { item, variant };
    }

    const bulb = await product('BULB');
    const bank = await product('BANK', 4500, { defaults: false });
    const bankLarge = await db.ItemVariant.create({
        item_id: bank.item.id, variant_sku: 'BANK-LARGE', variant_name: 'Large', attributes: { capacity: 20000 }
    });
    await db.ItemPrice.create({ item_id: bank.item.id, variant_id: bankLarge.id, currency: 'LKR', price_type: 'selling', price: '5000.00' });
    const bankNoPrice = await db.ItemVariant.create({ item_id: bank.item.id, variant_sku: 'BANK-NOPRICE', variant_name: 'Unpriced' });
    const inactiveVariant = await db.ItemVariant.create({ item_id: bank.item.id, variant_sku: 'BANK-INACTIVE', variant_name: 'Retired', is_active: false });
    const extra = await Promise.all(['THIRD', 'FOURTH', 'FIFTH', 'SIXTH'].map(sku => product(sku)));
    const inactiveItem = await product('RETIRED', 4000, { enabled: false, verified: false });
    let offer;
    let largeOffer;
    let bulbComponent;
    let bankComponent;
    const spec = { sku: 'camping', slug: 'Camping', name: 'Camping Combo', base_price: '6000.00', description: 'Fixture' };

    await t.test('authentication, explicit permissions and draft validation', async () => {
        await call('GET', '', undefined, null, 401);
        await call('GET', '', undefined, outsider, 403);
        await call('GET', '', undefined, viewer);
        await call('POST', '', spec, viewer, 403);
        await call('POST', '', { ...spec, base_price: '-1.00' }, granted, 400);
        offer = (await call('POST', '', spec, granted, 201)).data;
        assert.equal(offer.sku, 'CAMPING');
        assert.equal(offer.slug, 'camping');
        assert.equal(offer.status, 'draft');
        await call('POST', '', spec, granted, 409);
        await call('POST', '', { ...spec, sku: 'OTHER' }, granted, 409);
        await call('GET', `/${offer.id}/inventory`, undefined, viewer, 403);
        assert.equal((await call('GET', '/products?search=RETIRED')).data.length, 0);
        const bySku = await call('GET', '/products?search=BANK-LARGE');
        assert.deepEqual(bySku.data.map(row => row.id), [bank.item.id]);
        assert.equal(bySku.data[0].regular_price_from, '4500.00');

        assert.ok((await call('GET', `/products/${bank.item.id}/variants`)).data.some(row =>
            row.id === bankLarge.id && row.attributes.capacity === 20000));
    });

    await t.test('protected Admin receives only draft authoring grants and retains existing access', async () => {
        const origin = new URL(base).origin;
        const response = await fetch(origin + '/api/auth/me', {
            headers: { Authorization: `Bearer ${systemAdmin.token}` },
            signal: AbortSignal.timeout(10000)
        });
        assert.equal(response.status, 200);
        const profile = await response.json();
        assert.deepEqual(profile.data.permissions, [
            'combo_offers.create', 'combo_offers.update', 'combo_offers.view', 'inventory.view'
        ]);
        const created = (await call('POST', '', { ...spec, sku: 'admin-draft', slug: 'admin-draft' }, systemAdmin, 201)).data;
        const updated = (await call('PATCH', `/${created.id}`, {
            revision: created.revision, name: 'Protected Admin draft revised'
        }, systemAdmin)).data;
        assert.equal((await call('GET', `/${created.id}`, undefined, systemAdmin)).data.name, 'Protected Admin draft revised');
        await call('PATCH', `/${created.id}/status`, { revision: updated.revision, status: 'active' }, systemAdmin, 403);
        await call('POST', `/${created.id}/allocations`, {}, systemAdmin, 403);
        await call('POST', `/${created.id}/archive`, { revision: updated.revision }, systemAdmin, 403);
        await call('POST', '', { ...spec, sku: 'blocked', slug: 'blocked' }, outsider, 403);
    });

    async function mutate(method, suffix, body = {}, expected = 200) {
        const result = await call(method, `/${offer.id}${suffix}`, { revision: offer.revision, ...body }, granted, expected);
        if (expected < 300) offer = { ...offer, ...result.data };
        return result.data;
    }

    await t.test('components, ownership checks, five-product limit and serialized revision checks', async () => {
        await mutate('POST', '/components', { item_id: 9999 }, 404);
        bulbComponent = (await mutate('POST', '/components', { item_id: bulb.item.id })).component_id;
        const snapshot = (await call('GET', `/${offer.id}`)).data;
        assert.equal(snapshot.components[0].eligibleVariants[0].variant_id, bulb.variant.id);
        await mutate('POST', '/components', { item_id: bulb.item.id }, 409);
        bankComponent = (await mutate('POST', '/components', { item_id: bank.item.id })).component_id;
        await mutate('PUT', `/components/${bankComponent}/variants`, { variants: [
            { variant_id: bulb.variant.id }
        ] }, 400);
        await mutate('PUT', `/components/${bankComponent}/variants`, { variants: [
            { variant_id: inactiveVariant.id }
        ] }, 400);
        await mutate('PUT', `/components/${bankComponent}/variants`, { variants: [
            { variant_id: bankLarge.id }, { variant_id: bankLarge.id }
        ] }, 400);
        await mutate('PUT', `/components/${bankComponent}/variants`, { variants: [
            { variant_id: bankLarge.id, price_addition: '-0.01' }
        ] }, 400);
        await mutate('PUT', `/components/${bankComponent}/variants`, { variants: [
            { variant_id: bank.variant.id }, { variant_id: bankLarge.id, price_addition: '1000.00' },
            { variant_id: bankNoPrice.id, price_addition: '2000.00' }
        ] });
        await mutate('PUT', '/components/order', { component_ids: [bankComponent, bulbComponent] });
        const revision = offer.revision;
        const edits = await Promise.allSettled([
            call('PATCH', `/${offer.id}`, { revision, name: 'Camping Combo' }),
            call('PATCH', `/${offer.id}`, { revision, description: 'Concurrent change' })
        ]);
        assert.equal(edits.filter(result => result.status === 'fulfilled').length, 1);
        assert.match(edits.find(result => result.status === 'rejected').reason.message, /STALE_COMBO_REVISION/);
        await call('PATCH', `/${offer.id}`, { revision, description: 'Stale' }, granted, 409);
        offer = (await call('GET', `/${offer.id}`)).data;
        assert.deepEqual(offer.components.map(row => row.id), [bankComponent, bulbComponent]);
        const draft = offer;
        offer = (await call('POST', `/${offer.id}/duplicate`, {}, granted, 201)).data;
        const copied = (await call('GET', `/${offer.id}`)).data;
        const componentIds = copied.components.map(row => row.id);
        for (const product of extra.slice(0, 3)) componentIds.push((await mutate('POST', '/components', { item_id: product.item.id })).component_id);
        await mutate('POST', '/components', { item_id: extra[3].item.id }, 400);
        await assert.rejects(db.ComboOfferItem.create({
            combo_offer_id: offer.id, item_id: extra[3].item.id, position: 1
        }), /up to five components/);
        await mutate('PUT', '/components/order', { component_ids: [...componentIds].reverse() });
        assert.deepEqual((await call('GET', `/${offer.id}`)).data.components.map(row => row.id), componentIds.reverse());
        await mutate('DELETE', `/components/${componentIds[0]}`);
        await mutate('POST', '/components', { item_id: inactiveItem.item.id });
        const readiness = (await call('GET', `/${offer.id}/readiness`)).data;
        assert.ok(readiness.issues.some(issue => issue.code === 'PRODUCT_INACTIVE_OR_MISSING'));
        assert.ok(readiness.issues.some(issue => issue.code === 'VERIFIED_SHIPPING_WEIGHT_REQUIRED'));
        largeOffer = offer;
        offer = draft;
    });

    const selections = (variant = bankLarge) => [
        { component_id: bulbComponent, variant_id: bulb.variant.id },
        { component_id: bankComponent, variant_id: variant.id }
    ];
    const preview = (variant, expected = 200) =>
        call('POST', `/${offer.id}/pricing-preview`, { selections: selections(variant) }, granted, expected);

    await t.test('precise price range, configured price and conservative standalone savings', async () => {
        const price = (await preview()).data;
        assert.equal(price.configured_price, '7000.00');
        assert.equal(price.minimum, '6000.00');
        assert.equal(price.maximum, '8000.00');
        assert.equal(price.reference_total, '9000.00');
        assert.equal(price.standalone_comparison_price, '9000.00');
        assert.equal(price.savings, '2000.00');
        assert.equal(price.revision, offer.revision);
        await db.DiscountCampaign.create({ campaign_name: 'Standalone fixture', target_type: 'all_products',
            discount_type: 'fixed_amount', discount_value: '600.00', start_date: new Date(Date.now() - 60000),
            end_date: new Date(Date.now() + 60000), status: 'active' });
        assert.equal((await preview()).data.savings, '800.00');
        const unpriced = (await preview(bankNoPrice)).data;
        assert.equal(unpriced.configured_price, '8000.00');
        assert.equal(unpriced.savings, null);
        await preview(inactiveVariant, 400);
        await preview(bulb.variant, 400);
        await mutate('PUT', `/components/${bankComponent}/variants`, { variants: [
            { variant_id: bank.variant.id }, { variant_id: bankLarge.id, price_addition: '1000.00' }
        ] });
    });

    function upload(buffer, role = 'cover', revision = offer.revision) {
        const form = new FormData();
        form.set('revision', String(revision));
        form.set('role', role);
        form.set('alt_text', 'Fixture image');
        form.set('image', new Blob([buffer], { type: 'image/png' }), '../../fixture.png');
        return form;
    }
    const png = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#2468aa' } }).png().toBuffer();

    await t.test('private previews, invalid upload, replacement, reordering and preservation', async () => {
        await call('POST', `/${offer.id}/images`, upload(png), viewer, 403);
        await call('POST', `/${offer.id}/images`, upload(Buffer.from('not a PNG')), granted, 400);
        await call('POST', `/${offer.id}/images`, upload(png.subarray(0, 30)), granted, 400);
        const portrait = await sharp({
            create: {
                width: 800, height: 1200,
                channels: 3, background: '#2468aa'
            }
        }).png().toBuffer();

        const undersized = await sharp({
            create: {
                width: 600, height: 300,
                channels: 3, background: '#2468aa'
            }
        }).png().toBuffer();

        await call('POST', `/${offer.id}/images`, upload(portrait), granted, 400);
        await call('POST', `/${offer.id}/images`, upload(undersized), granted, 400);

        const first = (await call('POST', `/${offer.id}/images`, upload(png), granted, 201)).data;
        offer = { ...offer, ...first };
        const { COMBO_IMAGE_ROOT } = require('../services/comboOfferImages');
        const firstRow = await db.ComboOfferImage.findByPk(first.image.id);
        const storage = key => path.join(COMBO_IMAGE_ROOT, key);
        assert.equal(first.image.preview.width, 1200);
        assert.equal(first.image.preview.height, 600);
        assert.ok(Buffer.isBuffer(await call('GET', `/${offer.id}/images/${first.image.id}/content`)));
        await call('GET', `/${offer.id}/images/${first.image.id}/content`, undefined, null, 401);
        await call('GET', `/${largeOffer.id}/images/${first.image.id}/content`, undefined, granted, 404);

        // A shared historical reference must survive replacement.
        const shared = await db.ComboOfferImage.create({ combo_offer_id: largeOffer.id, storage_key: firstRow.storage_key, position: 0 });
        const next = (await call('POST', `/${offer.id}/images`, upload(png), granted, 201)).data;
        offer = { ...offer, ...next };
        await fs.access(storage(firstRow.storage_key));
        await shared.destroy();
        const replaced = await db.ComboOfferImage.findByPk(next.image.id);
        const replacement = (await call('POST', `/${offer.id}/images`, upload(png), granted, 201)).data;
        offer = { ...offer, ...replacement };
        await assert.rejects(fs.access(storage(replaced.storage_key)), { code: 'ENOENT' });

        const gallery = [];
        for (let i = 0; i < 2; i++) {
            const result = (await call('POST', `/${offer.id}/images`, upload(png, 'gallery'), granted, 201)).data;
            offer = { ...offer, ...result };
            gallery.push(result.image.id);
        }
        await mutate('PUT', '/images/order', { image_ids: [...gallery].reverse() });
        const images = (await call('GET', `/${offer.id}`)).data.images;
        assert.deepEqual(images.slice(1).map(row => row.id), gallery.reverse());
        await mutate('PATCH', `/images/${gallery[0]}`, { alt_text: 'Changed' });
        await mutate('DELETE', `/images/${gallery[1]}`);
        const imagesDir = path.join(COMBO_IMAGE_ROOT, 'images');
        const before = (await fs.readdir(imagesDir)).sort();
        await call('POST', `/${offer.id}/images`, upload(png, 'cover', 1), granted, 409);
        for (let attempt = 0; attempt < 20; attempt++) {
            if ((await fs.readdir(imagesDir)).length === before.length) break;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        assert.deepEqual((await fs.readdir(imagesDir)).sort(), before);
    });

    await t.test('publication is hard-blocked, stock contracts use the gate and archive preserves history', async () => {
        const readiness = (await call('GET', `/${offer.id}/readiness`)).data;
        assert.deepEqual(readiness.issues, []);
        assert.equal(readiness.ready, true);
        assert.equal(readiness.publication_enabled, false);
        await mutate('PATCH', '/status', { status: 'active' }, 409);
        await mutate('PATCH', '/status', { status: 'inactive' });
        await mutate('PATCH', '/status', { status: 'draft' });

        const location = await db.InventoryLocation.create({ code: 'WEB', name: 'Online', location_type: 'online' });
        const selected = (await call('GET', `/${offer.id}`)).data.components.flatMap(component => component.eligibleVariants);
        const commands = [];
        for (const [index, variant] of [bulb.variant, bankLarge].entries()) {
            const stock = await db.InventoryStock.create({
                item_id: variant.item_id, variant_id: variant.id, location_id: location.id, quantity_on_hand: 25, quantity_reserved: 5
            });
            commands.push({ operation: 'allocate', stock_id: stock.id, operation_key: `author-fixture-${index}`,
                eligible_variant_id: selected.find(row => row.variant_id === variant.id).id, quantity: index ? 12 : 20 });
        }
        await call('POST', `/${offer.id}/allocations`, commands[0], viewer, 403);
        process.env.NODE_ENV = 'development';
        try {
            const blocked = await call('POST', `/${offer.id}/allocations`, commands[0], granted, 409);
            assert.equal(blocked.code, 'COMBO_ALLOCATION_DISABLED');
        } finally {
            process.env.NODE_ENV = 'test';
        }
        for (const command of commands) await call('POST', `/${offer.id}/allocations`, command);
        const inventory = (await call('GET', `/${offer.id}/inventory?variant_ids=${bulb.variant.id}&variant_ids=${bankLarge.id}`)).data;
        assert.equal(inventory.available_complete_combo_quantity, 12);
        assert.equal(inventory.purchasing_enabled, false);
        assert.ok(inventory.stock.some(row => row.physical_quantity === '25.000' && row.dedicated_quantity === '20.000' &&
            row.reserved_quantity === '5.000' && row.general_sellable_quantity === '0.000'));
        const allocationId = inventory.stock.find(row => row.variant_id === bulb.variant.id).allocation_id;
        assert.equal((await call('GET', `/${offer.id}/allocations/${allocationId}/events`)).data.length, 1);
        await call('GET', `/${largeOffer.id}/allocations/${allocationId}/events`, undefined, granted, 404);
        await mutate('POST', '/archive', {}, 409);
        for (const [i, { stock_id, eligible_variant_id }] of commands.entries()) {
            await call('POST', `/${offer.id}/allocations`, { operation: 'release', stock_id, eligible_variant_id, operation_key: `release-${i}` });
        }
        await mutate('POST', '/archive');
        assert.equal(offer.status, 'archived');
        await mutate('PATCH', '', { name: 'Forbidden' }, 409);
        const copy = (await call('POST', `/${offer.id}/duplicate`, {}, granted, 201)).data;
        assert.equal(copy.status, 'draft');
        assert.equal(copy.base_price, '6000.00');
        const detail = (await call('GET', `/${copy.id}`)).data;
        assert.equal(detail.components.length, 2);
        assert.equal(detail.images.length, 0);
        assert.equal((await call('GET', `/${copy.id}/inventory`)).data.stock.every(row => row.allocation_id === null), true);
    });
    await t.test('compiled admin UI uses the disposable HTTP API', { skip: !browserDist, timeout: 90000 }, async () => {
        const { runComboAdminBrowser } = await import('./fixtures/comboAdminBrowser.mjs');
        await runComboAdminBrowser({
            origin: `http://127.0.0.1:${server.address().port}`,
            authorToken: granted.token, viewerToken: viewer.token, outsiderToken: outsider.token,
            systemAdminToken: systemAdmin.token, png
        });
    });
});
