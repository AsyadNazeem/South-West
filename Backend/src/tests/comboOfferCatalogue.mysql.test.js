'use strict';

const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const express = require('express');
const sharp = require('sharp');
const { DataTypes } = require('sequelize');

const socket = process.env.COMBO_TEST_SOCKET;
const database = process.env.COMBO_CATALOGUE_DATABASE;

test('Public combo catalogue on disposable MySQL', { skip: !socket || !database }, async t => {
    assert.equal(process.env.NODE_ENV, 'test');
    assert.match(socket, /^\/(?:private\/)?tmp\/sw-combo-db\.[A-Za-z0-9]+\/mysql\.sock$/);
    assert.match(database, /^sw_combo_test_[0-9a-f]{16}$/);
    process.env.UPLOAD_ROOT = path.join(path.dirname(socket), 'catalogue-uploads');
    process.env.FILE_BASE_URL = '';
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    process.env.CUSTOMER_JWT_SECRET = randomBytes(32).toString('hex');
    process.env.CHECKOUT_QUOTE_SECRET = randomBytes(32).toString('hex');
    const config = require('../config/sequelize-config');
    config.test = { database, username: 'root', password: '', dialect: 'mysql', logging: false, dialectOptions: { socketPath: socket } };
    const models = require('../models');
    const { sequelize } = models;
    t.after(() => sequelize.close());
    const [[identity]] = await sequelize.query('SELECT DATABASE() AS db, @@skip_networking AS localOnly, @@socket AS socket');
    assert.equal(identity.db, database);
    assert.equal(Number(identity.localOnly), 1);
    assert.equal(identity.socket.replace(/^\/private/, ''), socket.replace(/^\/private/, ''));

    const comboModels = Object.entries(models).filter(([name]) => name.startsWith('Combo')).map(([, model]) => model);
    for (const model of comboModels) sequelize.modelManager.removeModel(model);
    await sequelize.sync();
    for (const model of comboModels) sequelize.modelManager.addModel(model);
    const qi = sequelize.getQueryInterface();
    for (const name of ['20261204120000-create-product-url-history', '20261204180000-create-store-landing-urls',
        '20261205180000-create-merchant-review-and-sync', '20261212143000-create-order-stock-reservations']) {
        await require(`../migrations/${name}`).up(qi, DataTypes);
    }
    await qi.addIndex('checkout_idempotency', ['customer_id', 'idempotency_key'], {
        name: 'uq_checkout_customer_key', unique: true
    });
    const currentMigrations = [
        '20261217150000-create-combo-offers', '20261217160000-add-combo-authoring-permissions',
        '20261217161000-allow-atomic-combo-component-reordering', '20261217162000-add-combo-homepage-placement',
        '20261217163000-add-combo-variant-image', '20261217164000-create-combo-cart-lines',
        '20261217165000-add-combo-packaging-weight', '20261217166000-create-combo-order-snapshots',
        '20261217167000-create-combo-card-reservation-components',
        '20261217170000-create-combo-card-general-release-events'
    ].map(name => require(`../migrations/${name}`));

    const existingCustomer = await models.Customer.create({
        customer_code: 'COMBO-SCHEMA-UPGRADE', first_name: 'Existing', last_name: 'Customer',
        email: 'existing-cart@example.invalid'
    });
    const existingCart = await models.Cart.create({ customer_id: existingCustomer.id, status: 'active' });
    for (const migration of currentMigrations) await migration.up(qi, DataTypes);
    for (const migration of [...currentMigrations].reverse()) await migration.down(qi, DataTypes);
    assert.equal(await models.Cart.count({ where: { id: existingCart.id, status: 'active' } }), 1);
    assert.ok(!(await qi.showAllTables()).includes('order_combo_lines'));
    for (const migration of currentMigrations) await migration.up(qi, DataTypes);
    assert.equal(await models.Cart.count({ where: { id: existingCart.id, status: 'active' } }), 1);
    assert.equal(await models.Permission.count({ where: { name: require('../config/comboOfferPermissions').map(row => row.name) } }),
        require('../config/comboOfferPermissions').length);

    const { COMBO_IMAGE_ROOT } = require('../services/comboOfferImages');
    await fs.mkdir(path.join(COMBO_IMAGE_ROOT, 'images'), { recursive: true });
    const productMedia = 'items/images/catalogue-fixture.webp';
    await fs.mkdir(path.join(process.env.UPLOAD_ROOT, 'items/images'), { recursive: true });
    await sharp({ create: { width: 360, height: 360, channels: 3, background: '#dce4ee' } })
        .webp().toFile(path.join(process.env.UPLOAD_ROOT, productMedia));
    const online = await models.InventoryLocation.create({ name: 'Catalogue online', code: 'CAT-ON', location_type: 'online' });
    const other = await models.InventoryLocation.create({ name: 'Other online', code: 'CAT-OTHER', location_type: 'online' });
    const category = await models.Category.create({ name: 'Fixture Lights', code: 'FIXTURE-LIGHTS' });
    const warranty = await models.Warranty.create({ name: 'One year warranty', code: 'FIXTURE-WARRANTY',
        duration_value: 1, duration_unit: 'Years' });
    const specification = await models.ItemSpecification.create({ name: 'Housing', code: 'FIXTURE-HOUSING' });
    const colours = ['#efe2ca', '#c9e1ed', '#d9e3cb', '#ccc8e8', '#f0d2d6'];
    const products = [];
    for (let index = 0; index < 5; index++) {
        const item = await sequelize.transaction(transaction => models.Item.create({
            item_code: 'CAT' + index, item_name: 'Fixture Product ' + index, category_id: category.id,
            public_id: randomUUID(), slug: 'fixture-product-' + index, is_active: true,
            warranty_id: warranty.id, description: 'A compact product for the local combo configuration fixture.',
            shipping_weight: '0.500', shipping_weight_unit: 'kg', shipping_weight_verified: true
        }, { transaction }));
        await models.ItemSpecificationValue.create({ item_id: item.id, specification_id: specification.id, value: 'Aluminium' });
        const variant = await models.ItemVariant.create({
            item_id: item.id, variant_sku: item.item_code, variant_name: 'Standard', is_default: true
        });
        if (index !== 4) await models.ItemPrice.create({ item_id: item.id, variant_id: variant.id,
            currency: 'LKR', price_type: 'selling', price: '4500.00' });
        await models.ItemImage.create({ item_id: item.id, file_name: 'catalogue-fixture.webp',
            file_path: productMedia, mime_type: 'image/webp', is_primary: true });
        const stock = await models.InventoryStock.create({ item_id: item.id, variant_id: variant.id,
            location_id: online.id, quantity_on_hand: 100 });
        products.push({ item, variant, stock });
    }
    const campaign = await models.DiscountCampaign.create({
        campaign_name: 'Fixture Offer', target_type: 'selected_products', discount_type: 'percentage',
        discount_value: 10, status: 'active', start_date: new Date(Date.now() - 86400000),
        end_date: new Date(Date.now() + 86400000)
    });
    await models.DiscountCampaignItem.create({ campaign_id: campaign.id, item_id: products[3].item.id });
    async function photo(offer, position = 0, write = true) {
        const storage_key = 'images/' + randomUUID() + '.webp';
        if (write) await sharp({ create: { width: 1200, height: 600, channels: 3,
            background: colours[Number(offer.id) % colours.length] } })
            .composite([{ input: Buffer.from('<svg width="1200" height="600" viewBox="0 0 900 720"><rect x="175" y="170" width="215" height="380" rx="28" fill="#26354b"/><circle cx="555" cy="365" r="145" fill="#fcfaf3" stroke="#26354b" stroke-width="16"/><path d="M555 270v190m-95-95h190" stroke="#26354b" stroke-width="9" opacity=".4"/></svg>') }])
            .webp().toFile(path.join(COMBO_IMAGE_ROOT, storage_key));
        return models.ComboOfferImage.create({ combo_offer_id: offer.id, position, storage_key });
    }
    async function choice(offer, component, product, addition = 0, stock = product.stock) {
        const variant = await models.ComboOfferItemVariant.create({ combo_offer_id: offer.id,
            combo_offer_item_id: component.id, item_id: component.item_id, variant_id: product.variant.id, price_addition: addition });
        if (stock) await models.ComboStockAllocation.create({
            combo_offer_id: offer.id, combo_offer_item_variant_id: variant.id, variant_id: product.variant.id,
            stock_id: stock.id, available_quantity: 1
        });
        return variant;
    }
    async function fixture(slug, { name = slug, count = 2, status = 'active', featured = true, stock = true, publish = true,
        cover = true, price = '6000.00' } = {}) {
        const offer = await models.ComboOffer.create({ sku: slug.toUpperCase(), slug, name,
            show_on_homepage: featured, base_price: price, description: 'A local fixture for the South West combo catalogue.' });
        const components = [];
        for (const [index, product] of products.slice(0, count).entries()) {
            const component = await models.ComboOfferItem.create({ combo_offer_id: offer.id, position: index + 1, item_id: product.item.id });
            components.push(component);
            await choice(offer, component, product, 0, stock ? product.stock : null);
        }
        const image = await photo(offer, 0, cover);
        if (publish && status !== 'draft') await offer.update({ status, archived_at: status === 'archived' ? new Date() : null });
        return { offer, components, image };
    }

    for (let index = 0; index < 25; index++) {
        await fixture('range-' + index, { name: 'Portable Range ' + index, featured: false, stock: false });
    }
    const mixed = await fixture('two-stop-kit', { name: 'Two Stop Kit', featured: false, stock: false, publish: false });
    const alternativeImage = 'items/images/catalogue-variant.webp';
    await sharp({ create: { width: 360, height: 360, channels: 3, background: '#79a8d9' } })
        .webp().toFile(path.join(process.env.UPLOAD_ROOT, alternativeImage));
    const mappedImage = await models.ItemImage.create({ item_id: products[0].item.id, file_name: 'catalogue-variant.webp',
        file_path: alternativeImage, mime_type: 'image/webp' });
    const mixedVariants = [];
    for (const [index, component] of mixed.components.entries()) {
        const product = products[index];
        const base = await models.ComboOfferItemVariant.findOne({ where: { combo_offer_item_id: component.id } });
        await models.ComboStockAllocation.create({ combo_offer_id: mixed.offer.id, combo_offer_item_variant_id: base.id,
            variant_id: product.variant.id, stock_id: product.stock.id, available_quantity: 1 });
        const option = await models.ItemVariant.create({ item_id: product.item.id, variant_sku: 'TWO-ALT-' + index,
            variant_name: 'Travel edition', attributes: { Capacity: '20 Ah', Size: 'Compact', Colour: 'Blue' } });
        await models.ItemPrice.create({ item_id: product.item.id, variant_id: option.id, currency: 'LKR',
            price_type: 'selling', price: '4900.00' });
        const stock = await models.InventoryStock.create({ item_id: product.item.id, variant_id: option.id,
            location_id: other.id, quantity_on_hand: 15 });
        const eligible = await choice(mixed.offer, component, { variant: option }, index ? '200.50' : '500.25', stock);
        if (index === 0) await eligible.update({ image_id: mappedImage.id });
        mixedVariants.push(option);
    }
    await models.ItemVariant.create({ item_id: products[0].item.id, variant_sku: 'TWO-RESTRICTED', variant_name: 'Restricted' });
    await mixed.offer.update({ status: 'active' });
    const fixed = await fixture('camping-essentials', { name: 'Camping Essentials', publish: false });
    await photo(fixed.offer, 1);
    await fixed.offer.update({ status: 'active' });
    const variant = await fixture('weekend-lighting', { name: 'Weekend Lighting Kit', count: 5, stock: false, publish: false });
    const baseVariant = products[0].variant;
    // A cheap selection in another location cannot complete this five-product offer.
    const distant = await models.InventoryStock.create({ item_id: products[0].item.id, variant_id: baseVariant.id,
        location_id: other.id, quantity_on_hand: 20 });
    for (const [index, component] of variant.components.entries()) {
        const entry = await models.ComboOfferItemVariant.findOne({ where: { combo_offer_item_id: component.id } });
        await models.ComboStockAllocation.create({ combo_offer_id: variant.offer.id, combo_offer_item_variant_id: entry.id,
            variant_id: entry.variant_id, stock_id: index === 0 ? distant.id : products[index].stock.id, available_quantity: 1 });
    }
    for (const addition of [500, 1250]) {
        const replacement = await models.ItemVariant.create({ item_id: products[0].item.id,
            variant_sku: 'CAT-' + addition, variant_name: 'Upgrade ' + addition });
        const stock = await models.InventoryStock.create({ item_id: products[0].item.id, variant_id: replacement.id,
            location_id: online.id, quantity_on_hand: 50 });
        await choice(variant.offer, variant.components[0], { variant: replacement }, addition, stock);
    }
    await variant.offer.update({ status: 'active' });
    const unpriced = await fixture('studio-kit', { name: 'Studio Kit', count: 5 });
    const soldOut = await fixture('travel-bundle', { name: 'Travel Bundle', stock: false });
    await fixture('home-lighting', { name: 'Home Lighting Pack' });
    await fixture('emergency-kit', { name: 'Emergency Kit' });
    const fallback = await fixture('image-fallback', { name: 'Image Fallback', cover: false });
    const draft = await fixture('secret-draft', { status: 'draft', stock: false });
    const archived = await fixture('secret-archived', { status: 'archived', stock: false });
    const inactive = await fixture('secret-inactive', { status: 'inactive', stock: false });
    await fixture('invalid-components', { count: 1, stock: false, status: 'draft' });


    const { publicComboOfferRoutes, disposableComboOfferRoutes } = require('../routes/publicComboOfferRoutes');
    const enabled = await disposableComboOfferRoutes(models);
    const route = '/api/store/combo-offers';
    const dist = process.env.COMBO_CUSTOMER_DIST;
    const presentationOnly = process.env.COMBO_PRESENTATION_BROWSER_ONLY === '1';
    if (dist) assert.match(path.resolve(dist), /^\/(?:private\/)?tmp\/sw-phase(?:[78]|9[abc]|11[ab])-customer\.[A-Za-z0-9]+\/Customer\/dist$/);
    await models.HomepageSection.bulkCreate([
        { section_key: 'hero_banner', title: 'Hero', sort_order: 1 },
        { section_key: 'discount_products', title: 'Our Offers', sort_order: 3 },
        { section_key: 'combo_offers', title: 'Combo Offers', sort_order: 4 },
        { section_key: 'just_for_you', title: 'Just for You', sort_order: 12 }
    ]);
    async function start(router, preview, checkout = false, card = false) {
        const app = express();
        app.set('trust proxy', 'loopback');
        app.use(express.json());
        if (checkout) app.use(await require('../services/comboCheckoutGate').disposableComboCheckout(sequelize, { card }));
        app.use(route, router);
        let guestRoutes = require('../routes/guestCheckoutRoutes');
        let customerCheckout = require('../routes/customerCheckoutRoutes');
        if (checkout) {
            const proxyquire = require('proxyquire').noCallThru();
            const alerts = { sendOrderConfirmationEmail() { assert.fail('External customer email attempted'); },
                sendAdminNewOrderEmail() { assert.fail('External admin email attempted'); } };
            const availability = card ? { '../config/paymentAvailability': {
                isPaymentMethodEnabled: method => ['card', 'cash'].includes(method),
                isPaymentQuoteEnabled: method => ['card', 'cash'].includes(method)
            } } : {};
            const guest = proxyquire('../controllers/guestCheckoutController', {
                ...availability,
                '../services/emailService': alerts,
                '../config/sandboxEmailGate': { sandboxEmailsDisabled: () => true },
                './adminNotificationController': { notifyAdmins: async () => {} }
            });
            guestRoutes = proxyquire('../routes/guestCheckoutRoutes', { '../controllers/guestCheckoutController': guest });
            const customer = proxyquire('../controllers/customerCheckoutController', {
                ...availability, '../services/emailService': alerts,
                '../config/sandboxEmailGate': { sandboxEmailsDisabled: () => true },
                './adminNotificationController': { notifyAdmins: async () => {} }
            });
            customerCheckout = proxyquire('../routes/customerCheckoutRoutes', { '../controllers/customerCheckoutController': customer });
        }
        app.use('/api/guest-checkout', guestRoutes);
        app.use('/api/customer-auth', require('../routes/customerAuthRoutes'));
        app.use('/api/customer-orders', require('../routes/customerOrderRoutes'));
        app.use('/api/orders', require('../routes/orderRoutes'));
        app.use('/api/invoices', require('../routes/invoiceRoutes'));
        app.use('/api/deliveries', require('../routes/deliveryRoutes'));
        app.use('/api/auth', require('../routes/authRoutes'));
        app.use('/api/admin/combo-offers', require('../routes/comboOfferRoutes'));
        app.use('/api/customer-cart', require('../routes/customerCartRoutes'));
        app.use('/api/customer-checkout', customerCheckout);
        app.use('/api/customer/addresses', require('../routes/customerSelfAddressRoutes'));
        app.use('/api/delivery-districts', require('../routes/deliveryDistrictRoutes'));
        app.use('/api/delivery-areas', require('../routes/deliveryAreaRoutes'));
        app.use('/api/postcodes', require('../routes/postcodeRoutes'));
        if (dist) {
            app.use('/api/store/homepage-sections', (_req, res, next) => {
                res.locals.comboOffersEnabled = preview;
                next();
            }, require('../routes/publicHomepageSectionRoutes'));
            app.get('/api/store/campaign-countdown', (_req, res) =>
                res.json({ server_time: new Date().toISOString(), data: null }));
            const store = {
                'homepage-banners': 'publicHomepageBannerRoutes', 'categories': 'storeCategoryRoutes',
                'products': 'storeProductRoutes', 'website-theme': 'websiteThemeRoutes',
                'contact-information': 'publicContactInformationRoutes', 'brands': 'storeBrandRoutes'
            };
            for (const [resource, handler] of Object.entries(store)) app.use('/api/store/' + resource, require('../routes/' + handler));
            app.use('/uploads', express.static(process.env.UPLOAD_ROOT));
            app.use(express.static(dist, { index: false }));
            app.get(['/', '/combo-offers', '/combo-offers/:slug', '/shop', '/product/:slug', '/cart', '/checkout', '/checkout/:token', '/checkout/address/:token', '/account/orders', '/guest-orders/:orderId'], (_req, res) => res.sendFile(path.join(dist, 'index.html')));
        }
        if (process.env.COMBO_PRESENTATION_ADMIN_DIST) {
            const adminDist = path.resolve(process.env.COMBO_PRESENTATION_ADMIN_DIST);
            assert.match(adminDist, /^\/(?:private\/)?tmp\/sw-phase6-admin\.[A-Za-z0-9]+$/);
            app.use(express.static(adminDist, { index: false }));
            app.use('/admin', express.static(adminDist, { index: false }));
            app.get(['/admin', '/admin/{*page}'], (_req, res) => res.sendFile(path.join(adminDist, 'index.html')));
        }
        const server = await new Promise((resolve, reject) => {
            const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
            instance.on('error', reject);
        });
        t.after(() => new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
        }));
        return 'http://127.0.0.1:' + server.address().port;
    }
    const normal = await start(publicComboOfferRoutes, false);
    const preview = await start(enabled, true);
    async function json(url, status = 200) {
        const response = await fetch(preview + route + url);
        const result = await response.json();
        assert.equal(response.status, status, JSON.stringify(result));
        return result;
    }

    await t.test('normal router denies list, detail and media with active fixtures present', async () => {
        for (const suffix of ['', '?placement=homepage', '/camping-essentials', '/camping-essentials/images/' + fixed.image.id]) {
            const response = await fetch(normal + route + suffix);
            assert.equal(response.status, 404);
            assert.equal(response.headers.get('cache-control'), 'no-store');
        }
    });
    await t.test('safe fields, publication eligibility and exact fulfillable prices', async () => {
        const homepage = await json('?placement=homepage');
        assert.equal(homepage.data.length, 12);
        assert.equal(homepage.has_more, true);
        assert.ok(homepage.data.some(
            row => row.slug === mixed.offer.slug
        ), 'Non-featured active offers must appear');

        const { data } = homepage;
        const fixedRow = data.find(row => row.slug === fixed.offer.slug);
        assert.equal(fixedRow.product_count, 2);
        assert.equal(fixedRow.available_from_price, '6000.00');
        assert.equal(fixedRow.standalone_comparison_price, '9000.00');
        assert.equal(fixedRow.savings_amount, '3000.00');
        assert.equal(fixedRow.savings_percentage, 33);
        assert.equal(fixedRow.gallery_images.length, 2);
        assert.ok(!/storage_key|created_by|location_id|allocation|quantity|components/.test(
            JSON.stringify(data, (key, value) => {
                if (key === 'available_quantity') {
                    assert.ok(
                        value === null ||
                        (Number.isSafeInteger(value) && value >= 0),
                        'Public combo quantity must be a non-negative integer or null'
                    );
                    return undefined;
                }
                return value;
            })
        ));
        const variable = data.find(row => row.slug === variant.offer.slug);
        assert.equal(variable.product_count, 5);
        assert.equal(variable.requires_configuration, true);
        assert.equal(variable.minimum_configured_price, '6000.00');
        assert.equal(variable.available_from_price, '6500.00');
        assert.equal(variable.available_maximum_price, '7250.00');
        assert.equal(variable.savings_amount, undefined);
        assert.equal(data.find(row => row.slug === unpriced.offer.slug).standalone_comparison_price, undefined);
        assert.equal(data.find(row => row.slug === soldOut.offer.slug).available, false);
        assert.deepEqual((await json('/camping-essentials')).data.components,
            [{ name: 'Fixture Product 0' }, { name: 'Fixture Product 1' }]);
        for (const slug of ['secret-draft', 'secret-archived', 'secret-inactive', 'invalid-components']) await json('/' + slug, 404);
    });
    await t.test('homepage keeps eligible offers when all homepage flags are unset', async () => {
        const query = '?placement=homepage';
        const before = await json(query);
        assert.ok(before.data.some(row => row.slug === fixed.offer.slug));
        const originallyFeatured = await models.ComboOffer.findAll({
            attributes: ['id'], where: { show_on_homepage: true }
        });
        assert.ok(originallyFeatured.length > 0);
        try {
            await models.ComboOffer.update({ show_on_homepage: false }, { where: { show_on_homepage: true } });
            assert.deepEqual(await json(query), before);
        } finally {
            await models.ComboOffer.update({ show_on_homepage: true }, {
                where: { id: originallyFeatured.map(row => row.id) }
            });
        }
    });
    await t.test('name search, sorting and bounded pagination', async () => {
        const first = await json('?search=portable');
        assert.equal(first.data.length, 24);
        assert.equal(first.has_more, true);
        const second = await json('?search=Portable&page=2');
        assert.deepEqual(second.data.map(row => row.slug), ['range-0']);
        assert.equal(second.has_more, false);
        assert.equal((await json('?search=%25')).data.length, 0);
        await json('?page=101', 400);
        await json('?sort=other', 400);
        assert.equal((await json('?sort=price-desc')).data[0].slug, variant.offer.slug);
    });
    await t.test('published images only, with bounded card size and private paths', async () => {
        const url = preview + route + '/camping-essentials/images/' + fixed.image.id;
        const response = await fetch(url + '?size=card');
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'image/webp');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const { width, height } = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
        // The 2:1 production card fixture is scaled down without cropping.
        assert.deepEqual({ width, height }, { width: 960, height: 480 });
        assert.equal((await fetch(url)).status, 200);
        for (const entry of [draft, inactive, archived, fallback]) {
            const suffix = '/' + entry.offer.slug + '/images/' + entry.image.id;
            await json(suffix, 404);
            await json('/camping-essentials/images/' + entry.image.id, 404);
        }
        await json('/camping-essentials/images/%2E%2E%2Fa.webp', 404);
    });

    await t.test('configuration validation, exact totals and single-location availability', async () => {
        const suffix = '/two-stop-kit/configuration';
        const configUrl = route + suffix;
        const revision = (await json('/two-stop-kit')).data.revision;
        const pick = (index, variant) => ({ component_id: String(mixed.components[index].id), variant_id: String(variant.id) });
        const travel = [pick(0, mixedVariants[0]), pick(1, mixedVariants[1])];
        async function request(body, expected = 200, origin = preview, url = configUrl) {
            const response = await fetch(origin + url, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
            });
            const payload = await response.json();
            assert.equal(response.status, expected, JSON.stringify(payload));
            assert.equal(response.headers.get('cache-control'), 'no-store');
            return payload;
        }
        const empty = { revision, selections: [] };
        const partial = (await request({ ...empty, selections: travel.slice(0, 1) })).data;
        assert.equal(partial.complete, false);
        assert.equal(partial.indicative_price, '6500.25');
        assert.equal(partial.components[1].variants.find(row => row.variant_name === 'Standard').in_stock, false);
        assert.equal(partial.components[1].variants.find(row => row.variant_name === 'Travel edition').in_stock, true);
        assert.equal(partial.components[0].variants.length, 2);
        assert.equal(partial.components[0].warranty.duration_unit, 'Years');
        assert.deepEqual(partial.components[0].specifications, [{ name: 'Housing', value: 'Aluminium' }]);
        assert.match(partial.components[0].variants.find(row => row.image).image.url, /catalogue-variant.webp$/);
        assert.ok(!/stock_id|location_id|available_quantity|file_path/.test(JSON.stringify(partial)));
        const invalid = [travel[0], pick(1, products[1].variant)];
        assert.equal((await request({ ...empty, selections: invalid })).data.available, false);
        assert.equal((await request({ ...empty, confirm: true, selections: invalid }, 409)).code, 'CONFIGURATION_OUT_OF_STOCK');
        assert.equal((await request({ ...empty, confirm: true }, 422)).code, 'INCOMPLETE_CONFIGURATION');
        const complete = (await request({ ...empty, confirm: true, selections: travel })).data;
        assert.equal(complete.confirmed, true);
        assert.equal(complete.configured_price, '6700.75');
        assert.equal(complete.total_additions, '700.75');
        assert.equal(complete.standalone_comparison_price, '9800.00');
        assert.equal(complete.savings, '3099.25');
        assert.equal((await request({ ...empty, confirm: true, selections: travel, quantity: 2 }, 409)).code, 'CONFIGURATION_OUT_OF_STOCK');
        assert.equal((await request({ ...empty, selections: travel, quantity: 2 })).data.configured_total, '13401.50');
        assert.equal((await request({ ...empty, selections: [pick(0, mixedVariants[1])] }, 422)).code, 'INELIGIBLE_VARIANT');
        for (const input of [
            { ...empty, selections: [travel[0], travel[0]] },
            { ...empty, selections: [{ ...travel[0], price: -1 }] },
            { ...empty, price: -1 },
            { ...empty, quantity: 0 }
        ]) assert.equal((await request(input, 400)).code, 'INVALID_CONFIGURATION');
        const stale = await request({ ...empty, revision: revision - 1 }, 409);
        assert.equal(stale.code, 'STALE_COMBO_REVISION');
        assert.equal(stale.data.revision, revision);
        await request(empty, 404, normal);
        await request(empty, 404, preview, route + '/secret-draft/configuration');
        const allFixed = (await json('/camping-essentials')).data;
        const fixedPreview = (await request({ revision: allFixed.revision, selections: [] }, 200,
            preview, route + '/camping-essentials/configuration')).data;
        assert.ok(fixedPreview.components.every(component => component.variants.length === 1 && component.variants[0].in_stock));
        const five = (await json('/weekend-lighting')).data;
        const fivePreview = (await request({ revision: five.revision, selections: [] }, 200,
            preview, route + '/weekend-lighting/configuration')).data;
        assert.equal(fivePreview.components.length, 5);
        assert.ok(!fivePreview.components[0].variants.find(row => row.variant_name === 'Standard').in_stock);
    });

    await t.test('Chrome storefront on real local API and disposable fixtures', { skip: !dist || presentationOnly }, async () => {
        const runner = await import(pathToFileURL(path.join(__dirname, 'fixtures', 'comboCatalogueBrowser.mjs')));
        await runner.verifyComboStorefront({
            preview, normal,
            clearFeatured: () => models.ComboOffer.update({ show_on_homepage: false }, { where: { show_on_homepage: true } })
        });
    });
    await t.test('Chrome configuration, progress and price updates with real APIs', { skip: !dist || presentationOnly }, async () => {
        const runner = await import(pathToFileURL(path.join(__dirname, 'fixtures', 'comboConfigurationBrowser.mjs')));
        await runner.verifyComboConfiguration({
            preview,
            bumpRevision: () => models.ComboOffer.update({ description: 'A refreshed local configuration fixture.' },
                { where: { id: mixed.offer.id } }),
            useLongProductName: name => sequelize.transaction(transaction => products[0].item.update({ item_name: name }, { transaction }))
        });
    });

    let requestAddress = 0;
    function authHeaders(token, guestToken) {
        return {
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
            ...(guestToken ? { 'x-guest-checkout-token': guestToken } : {}),
            'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(),
            'X-Forwarded-For': '192.0.2.' + (++requestAddress % 250 + 1)
        };
    }
    async function request(method, resource, { token, guestToken, data, status = 200, origin = preview, key } = {}) {
        const response = await fetch(origin + '/api' + resource, {
            method, signal: AbortSignal.timeout(10000), headers: { ...authHeaders(token, guestToken), ...(key ? { 'Idempotency-Key': key } : {}) }, body: data === undefined ? undefined : JSON.stringify(data)
        });
        const payload = await response.json();
        assert.equal(response.status, status, JSON.stringify(payload));
        return payload;
    }
    async function account(name) {
        const customer = await models.Customer.create({ customer_code: name, first_name: name,
            last_name: 'Fixture', email: name.toLowerCase() + '@example.invalid', email_verified_at: new Date() });
        const sessionId = randomUUID();
        const token = require('jsonwebtoken').sign({ customerId: customer.id, sessionId, type: 'customer' },
            process.env.CUSTOMER_JWT_SECRET, { issuer: 'south-west-api', audience: 'south-west-customers', expiresIn: '1h' });
        await models.CustomerSession.create({ customer_id: customer.id, session_uuid: sessionId,
            token_hash: createHash('sha256').update(token).digest('hex'), expires_at: new Date(Date.now() + 3600000) });
        return { customer, token };
    }
    async function configFor(fixture, slug, picks, quantity = 1) {
        return { slug, revision: (await json('/' + slug)).data.revision, quantity,
            selections: fixture.components.map((component, index) => ({
                component_id: String(component.id), variant_id: String(picks[index].id)
            })) };
    }
    function setStock(offer, quantity) {
        // Only the explicitly disposable fixture adjusts balances. Cart requests are read-only against stock.
        return models.ComboStockAllocation.update({ available_quantity: quantity }, { where: { combo_offer_id: offer.id } });
    }

    async function stockState() {
        const [physical] = await sequelize.query('SELECT id, quantity_on_hand, quantity_reserved FROM inventory_stock ORDER BY id');
        const [[{ reservations }]] = await sequelize.query('SELECT COUNT(*) AS reservations FROM order_stock_reservations');
        return { physical, reservations, movements: await models.InventoryStockMovement.count() };
    }

    if (process.env.COMBO_INDEPENDENT_ACCEPTANCE === '1') {
        await t.test('independent combo inventory, checkout and settlement', { timeout: 90000 }, async accepted => {
            const origin = await start(await disposableComboOfferRoutes(models), true, true, true);
            await require('./fixtures/independentComboCheckout')({
                models, origin, request, account, configFor, mixed, mixedVariants, products,
                diagnostic: message => accepted.diagnostic(message)
            });
        });
        return;
    }

    await t.test('guest and registered combo carts, aggregation and checkout protection', async () => {
        const initialStock = await stockState();
        const root = '/store/combo-offers/cart/';
        const standard = await configFor(mixed, 'two-stop-kit', products.map(product => product.variant));
        const alternate = await configFor(mixed, 'two-stop-kit', mixedVariants);
        await setStock(mixed.offer, 3);
        const { token, customer } = await account('CART-OWNER');
        const other = await account('CART-OTHER');
        const created = await request('POST', root + 'guest', { data: standard });
        const guestToken = created.token;
        const key = created.data.lines[0].key;
        assert.match(key, /^[0-9a-f]{64}$/);
        assert.equal(created.data.lines[0].line_total, '6000.00');
        assert.equal((await request('GET', root + 'guest', { guestToken })).data.lines.length, 1);

        await request('POST', '/guest-checkout/session/items', { guestToken, data: {
            item_id: products[2].item.id, variant_id: products[2].variant.id, quantity: 1
        } });
        const ordinary = await request('GET', '/guest-checkout/session', { guestToken });
        assert.equal(ordinary.data.items.length, 1);
        assert.equal(ordinary.data.has_combo_lines, true);
        assert.match((await request('POST', '/guest-checkout/quote', { guestToken, data: {}, status: 409 })).message, /Remove combo/);
        const delivery = { recipient_name: 'Cart Fixture', customer_email: 'cart-fixture@example.invalid',
            phone: '0771234567', address_line_1: '1 Fixture Road', city: 'Colombo', district_id: 1, area_id: 1,
            postal_code: '00100', payment_method: 'cash' };
        assert.match((await request('POST', '/guest-checkout', { guestToken, data: delivery, status: 409 })).message, /Remove combo/);

        await request('POST', root + 'customer', { token, data: standard });
        const second = await request('POST', root + 'customer', { token, data: { ...alternate, selections: [...alternate.selections].reverse() } });
        assert.equal(second.data.lines.length, 2);
        const otherKey = second.data.lines.find(line => line.key !== key).key;
        await request('DELETE', root + 'customer/' + key, { status: 401 });
        await request('DELETE', root + 'customer/' + key, { token: other.token, status: 404 });
        await request('POST', root + 'customer', { token, data: { ...standard, unit_price: -1 }, status: 400 });
        await request('POST', root + 'customer', { token, data: { ...standard, revision: standard.revision - 1 }, status: 409 });
        await request('POST', root + 'customer', { token, status: 422, data: {
            ...standard, selections: [{ ...standard.selections[0], variant_id: standard.selections[1].variant_id }, standard.selections[1]]
        } });
        await request('POST', root + 'customer', { token, data: standard, origin: normal, status: 404 });
        const merged = await request('POST', root + 'customer/merge-guest', { token, guestToken });
        assert.equal(merged.data.lines.find(line => line.key === key).quantity, 2);
        assert.equal(merged.data.count, 4);
        assert.equal((await request('GET', root + 'guest', { guestToken })).data.lines.length, 0);
        assert.equal((await request('POST', root + 'customer/merge-guest', { token, guestToken })).merged, false);
        assert.equal((await request('GET', '/customer-cart', { token })).has_combo_lines, true);
        const owned = await models.Cart.findOne({ where: { customer_id: customer.id, status: 'active' } });
        const checkout = { cart_id: owned.id, address_id: 999, payment_method: 'cash' };
        for (const endpoint of ['/customer-checkout/quote', '/customer-checkout']) {
            assert.match((await request('POST', endpoint, { token, data: checkout, status: 409 })).message, /Remove combo/);
        }
        const increased = await request('PATCH', root + 'customer/' + key + '/quantity', { token, data: { quantity: 3 } });
        assert.equal(increased.data.lines.find(line => line.key === key).line_total, '18000.00');
        await request('PATCH', root + 'customer/' + key + '/quantity', { token, data: { quantity: 4 }, status: 409 });
        await request('PATCH', root + 'customer/' + key + '/quantity', { token, data: { quantity: 2 } });
        const edited = await request('PATCH', root + 'customer/' + otherKey, { token, data: standard });
        assert.equal(edited.data.lines.length, 1);
        assert.equal(edited.data.lines[0].quantity, 3);

        const fiveFirst = await configFor(variant, 'weekend-lighting', [
            await models.ItemVariant.findOne({ where: { variant_sku: 'CAT-500' } }), ...products.slice(1).map(product => product.variant)
        ]);
        const alternateFive = await models.ItemVariant.findOne({ where: { variant_sku: 'CAT-1250' } });
        const fiveSecond = { ...fiveFirst, selections: fiveFirst.selections.map((selection, index) =>
            index === 0 ? { ...selection, variant_id: String(alternateFive.id) } : selection) };
        assert.equal((await request('POST', root + 'customer', { token, data: fiveFirst })).data.lines.at(-1).product_count, 5);
        assert.match((await request('POST', root + 'customer', { token, data: fiveSecond, status: 409 })).message, /combined quantity/);

        await mixed.offer.update({ base_price: '6100.00' });
        const repriced = (await request('GET', root + 'customer', { token })).data.lines.find(line => line.key === key);
        assert.equal(repriced.unit_price, '6100.00');
        assert.equal(repriced.previous_unit_price, '6000.00');
        assert.match(repriced.issue, /changed/);
        await setStock(mixed.offer, 0);
        assert.equal((await request('GET', root + 'customer', { token })).data.lines.find(line => line.key === key).available, false);
        await request('DELETE', root + 'customer/' + key, { token });
        await mixed.offer.update({ base_price: '6000.00' });
        await setStock(mixed.offer, 3);

        const retiring = await configFor(unpriced, 'studio-kit', products.map(product => product.variant));
        const retireCart = await request('POST', root + 'guest', { data: retiring });
        await unpriced.offer.update({ status: 'archived', archived_at: new Date() });
        const retired = await request('GET', root + 'guest', { guestToken: retireCart.token });
        assert.equal(retired.data.lines[0].editable, false);
        assert.equal(retired.data.lines[0].selections.length, 5);
        await request('DELETE', root + 'guest/' + retired.data.lines[0].key, { guestToken: retireCart.token });
        assert.deepEqual(await stockState(), initialStock);
        assert.equal(await models.Order.count(), 0);
        assert.equal(await models.Payment.count(), 0);
    });

    await t.test('Chrome mixed cart with real APIs', { skip: !dist || presentationOnly }, async () => {
        const initialStock = await stockState();
        const runner = await import(pathToFileURL(path.join(__dirname, 'fixtures', 'comboCartBrowser.mjs')));
        await runner.verifyComboCart({
            preview, normal,
            ordinary: { item_id: products[2].item.id, variant_id: products[2].variant.id, quantity: 1 },
            reprice: price => mixed.offer.update({ base_price: price }),
            stock: quantity => setStock(mixed.offer, quantity)
        });
        assert.deepEqual(await stockState(), initialStock);
        assert.equal(await models.Order.count(), 0);
        assert.equal(await models.Payment.count(), 0);
    });

    await t.test('disposable COD mixed checkout, immutable snapshots and atomic inventory', { timeout: 90000 }, async t => {
        const checkoutOrigin = await start(await disposableComboOfferRoutes(models), true, true);
        const root = '/store/combo-offers/cart/';
        const district = await models.DeliveryDistrict.create({ district_name: 'Colombo', status: 1 });
        const area = await models.DeliveryArea.create({ district_id: district.id, area_name: 'Checkout Fixture',
            first_kg_charge: 40, additional_kg_charge: 20, status: 1 });
        await models.StockConfirmationSetting.create({ id: 1, enabled: false, primary_phone: '' });
        const address = { recipient_name: 'Checkout Fixture', customer_email: 'checkout-fixture@example.invalid',
            phone: '0771234567', address_line_1: 'Fixture Road', city: 'Colombo', country: 'Sri Lanka', postal_code: '00800',
            district_id: district.id, area_id: area.id };
        const billing = { ...address, address_line_1: 'Second Fixture Road' };
        const ordinary = { item_id: products[2].item.id, variant_id: products[2].variant.id, quantity: 1 };
        const guestOrder = { ...address, billing_same_as_shipping: false, billing_address: billing, payment_method: 'cash' };
        const mixedConfig = async quantity => configFor(mixed, 'two-stop-kit', products.map(product => product.variant), quantity);
        const createGuest = async (config, ordinaryItem = false) => {
            let guestToken;
            if (ordinaryItem) guestToken = (await request('POST', '/guest-checkout/session', {
                origin: checkoutOrigin, data: ordinary, status: 201
            })).token;
            const added = await request('POST', root + 'guest', { origin: checkoutOrigin, data: config, guestToken });
            return guestToken || added.token;
        };
        const guestQuote = async (guestToken, status = 200) =>
            (await request('POST', '/guest-checkout/quote', { origin: checkoutOrigin, guestToken, data: guestOrder, status })).data;
        const submitGuest = (guestToken, fingerprint, key, status = 201) =>
            request('POST', '/guest-checkout', { origin: checkoutOrigin, guestToken, key, status,
                data: { ...guestOrder, quotation_fingerprint: fingerprint } });

        await mixed.offer.update({ packaging_weight: '250.000', packaging_weight_unit: 'g' });
        await setStock(mixed.offer, 4);
        const guestToken = await createGuest(await mixedConfig(2), true);
        const quote = await guestQuote(guestToken);
        assert.equal(quote.combo_subtotal, 12000);
        assert.equal(quote.subtotal, 16500);
        assert.equal(quote.total_weight_kg, 3);
        assert.equal(quote.total_amount, 16500 + quote.shipping_amount);
        await request('POST', '/guest-checkout/quote', { origin: checkoutOrigin, guestToken,
            data: { ...guestOrder, payment_method: 'card' }, status: 409 });
        await submitGuest(guestToken, 'stale', randomUUID(), 409);
        const key = randomUUID();
        const { data: { order } } = await submitGuest(guestToken, quote.quotation_fingerprint, key);
        assert.equal((await submitGuest(guestToken, quote.quotation_fingerprint, key, 200)).data.order.id, order.id);
        const parent = await models.ComboOrderLine.findOne({ where: { order_id: order.id } });
        const components = await models.ComboOrderComponent.findAll({ where: { order_combo_line_id: parent.id } });
        assert.equal(components.length, 2);
        assert.equal(parent.snapshot.packaging_weight.milligrams, 250000);
        assert.equal(parent.snapshot.order_shipment_weight_mg, 3000000);
        assert.equal(components[0].snapshot.allocated_unit_price, '3000.00');
        assert.equal(components[0].snapshot.allocated_line_total, '6000.00');
        const [joined] = await sequelize.query('SELECT line_total FROM order_items WHERE order_combo_line_id = ?', { replacements: [parent.id] });
        assert.equal(joined.reduce((sum, item) => sum + Number(item.line_total), 0), 12000);
        assert.equal(await models.InventoryStockMovement.count({ where: { reference_id: order.id, reference_type: 'order' } }), 3);
        assert.equal(await models.ComboStockAllocationEvent.count({ where: { reason: 'COD combo sale' } }), 2);
        assert.equal(await models.OrderAddress.count({ where: { order_id: order.id } }), 2);
        assert.equal(await models.Invoice.count({ where: { order_id: order.id } }), 1);

        const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { return body; } };
        const cancellation = await require('../controllers/orderStatusController').updateOrderStatus(
            { params: { id: order.id }, body: { status: 'cancelled', reason: 'Fixture cancellation' } }, response
        );
        assert.equal(response.statusCode, 409);
        assert.match(cancellation.message, /stock restoration workflow/);
        await require('../controllers/inventoryStockMovementController').createInventoryStockMovement(
            { body: { movement_type: 'customer_return', reference_type: 'order', reference_id: order.id } }, response
        );
        assert.equal(response.statusCode, 409);

        const { customer, token } = await account('CHECKOUT-OWNER');
        const saved = await models.CustomerAddress.create({ ...address, customer_id: customer.id, is_default: true });
        const dates = { status: 'active', start_date: new Date(Date.now() - 86400000), end_date: new Date(Date.now() + 86400000) };
        for (const [code, minimum] of [['FIXTURE10', 3000], ['FIXTUREHIGH', 5000]]) {
            await models.Promotion.create({ ...dates, promotion_code: code, promotion_name: code,
                promotion_type: 'percentage', discount_value: 10, minimum_order_amount: minimum });
        }
        await request('POST', '/customer-cart/items', { origin: checkoutOrigin, token, data: ordinary });
        await request('POST', root + 'customer', { origin: checkoutOrigin, token, data: await mixedConfig(1) });
        const accountCart = await models.Cart.findOne({ where: { customer_id: customer.id, status: 'active' } });
        const customerOrder = { cart_id: accountCart.id, address_id: saved.id, promo_code: 'FIXTURE10', payment_method: 'cash' };
        const registeredQuote = (await request('POST', '/customer-checkout/quote', {
            origin: checkoutOrigin, token, data: customerOrder
        })).quote;
        assert.equal(registeredQuote.combo_subtotal, 6000);
        assert.equal(registeredQuote.promo_discount_amount, 450);
        assert.equal(registeredQuote.total_amount, 10050 + registeredQuote.shipping_amount);
        await request('POST', '/customer-checkout/quote', { origin: checkoutOrigin, token, status: 400,
            data: { ...customerOrder, promo_code: 'FIXTUREHIGH' } });
        const customerKey = randomUUID();
        const orderBody = { ...customerOrder, quotation_fingerprint: registeredQuote.quotation_fingerprint };
        const registered = await request('POST', '/customer-checkout', {
            origin: checkoutOrigin, token, key: customerKey, data: orderBody, status: 201
        });
        const replay = await request('POST', '/customer-checkout', { origin: checkoutOrigin, token, key: customerKey, data: orderBody });
        assert.equal(replay.order.id, registered.order.id);
        await request('POST', '/customer-checkout', { origin: checkoutOrigin, token, key: customerKey, status: 409,
            data: { ...orderBody, promo_code: null } });

        const staleGuest = await createGuest(await mixedConfig(1));
        const oldTerms = await guestQuote(staleGuest);
        await mixed.offer.update({ base_price: '6200.00' });
        await guestQuote(staleGuest, 409);
        await submitGuest(staleGuest, oldTerms.quotation_fingerprint, randomUUID(), 409);
        await parent.reload();
        assert.equal(parent.snapshot.unit_price, '6000.00');
        assert.ok(await models.ComboOrderComponent.findOne({ where: { id: components[0].id } }));
        await setStock(mixed.offer, 1);
        const competing = await Promise.all([createGuest(await mixedConfig(1)), createGuest(await mixedConfig(1))]);
        const quotes = await Promise.all(competing.map(value => guestQuote(value)));
        await sequelize.query(`CREATE TRIGGER fixture_combo_order_failure BEFORE INSERT ON order_combo_components
            FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Fixture rollback'`);
        const baseline = await stockState();
        const orderCount = await models.Order.count();
        await submitGuest(competing[0], quotes[0].quotation_fingerprint, randomUUID(), 500);
        assert.deepEqual(await stockState(), baseline);
        assert.equal(await models.Order.count(), orderCount);
        await sequelize.query('DROP TRIGGER fixture_combo_order_failure');
        const results = await Promise.all(competing.map((token, index) => fetch(checkoutOrigin + '/api/guest-checkout', {
            method: 'POST', headers: authHeaders(undefined, token),
            body: JSON.stringify({ ...guestOrder, quotation_fingerprint: quotes[index].quotation_fingerprint })
        })));
        assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
        assert.equal(await models.Order.count(), orderCount + 1);
        assert.equal((await stockState()).reservations, 0);

        // Both complete configurations fit separately, but their locations differ.
        await setStock(mixed.offer, 3);
        const splitGuest = await createGuest(await mixedConfig(1));
        const remoteConfig = await configFor(mixed, 'two-stop-kit', mixedVariants);
        await request('POST', root + 'guest', { origin: checkoutOrigin, guestToken: splitGuest, data: remoteConfig });
        const splitQuote = await request('POST', '/guest-checkout/quote', {
            origin: checkoutOrigin, guestToken: splitGuest, data: guestOrder, status: 409
        });
        assert.match(splitQuote.message, /single eligible location/);

        const alternativeStock = await models.InventoryStock.create({ item_id: products[0].item.id,
            variant_id: mixedVariants[0].id, location_id: online.id, quantity_on_hand: 20 });
        const alternativeEligibility = await models.ComboOfferItemVariant.findOne({
            where: { combo_offer_id: mixed.offer.id, variant_id: mixedVariants[0].id }
        });
        const alternativeAllocation = await models.ComboStockAllocation.create({
            combo_offer_id: mixed.offer.id, combo_offer_item_variant_id: alternativeEligibility.id,
            variant_id: mixedVariants[0].id, stock_id: alternativeStock.id, available_quantity: 3
        });
        await setStock(mixed.offer, 3);
        const multi = await createGuest(await mixedConfig(1));
        const secondConfig = await configFor(mixed, 'two-stop-kit', [mixedVariants[0], products[1].variant]);
        await request('POST', root + 'guest', { origin: checkoutOrigin, guestToken: multi, data: secondConfig });
        const multiQuote = await guestQuote(multi);
        assert.equal(multiQuote.combo_lines.length, 2);
        assert.equal(multiQuote.combo_subtotal, 12900.25);
        // Stock at the common location disappears after the quote. The remote
        // allocation is still positive, so a location-splitting plan would pass.
        await alternativeAllocation.update({ available_quantity: 0 });
        const beforeRejection = await stockState();
        const eventsBeforeRejection = await models.ComboStockAllocationEvent.count();
        const ordersBeforeRejection = await models.Order.count();
        const rejected = await submitGuest(multi, multiQuote.quotation_fingerprint, randomUUID(), 409);
        assert.match(rejected.message, /single eligible location/);
        assert.deepEqual(await stockState(), beforeRejection);
        assert.equal(await models.ComboStockAllocationEvent.count(), eventsBeforeRejection);
        assert.equal(await models.Order.count(), ordersBeforeRejection);

        await alternativeAllocation.update({ available_quantity: 3 });
        const multiOrder = await submitGuest(multi, multiQuote.quotation_fingerprint, randomUUID());
        const savedLines = await models.ComboOrderLine.findAll({ where: { order_id: multiOrder.data.order.id } });
        assert.equal(savedLines.length, 2);
        const picks = await models.ComboOrderComponent.findAll({
            where: { order_combo_line_id: savedLines.map(line => line.id) }
        });
        assert.equal(picks.length, 4);
        for (const pick of picks) {
            assert.equal(String(pick.snapshot.location_id), String(online.id));
            assert.equal(pick.snapshot.location_name, online.name);
            const movement = await models.InventoryStockMovement.findByPk(pick.snapshot.movement_id);
            assert.equal(String(movement.location_id), String(online.id));
            assert.equal(String(movement.reference_id), String(multiOrder.data.order.id));
        }

        await models.ItemPrice.create({
            item_id: products[4].item.id, variant_id: products[4].variant.id,
            price_type: 'selling', currency: 'LKR', price: 4000
        });
        const fiveVariant = await models.ItemVariant.findOne({ where: { variant_sku: 'CAT-500' } });
        await models.ItemPrice.create({ item_id: products[0].item.id, variant_id: fiveVariant.id,
            price_type: 'selling', currency: 'LKR', price: 5000 });
        const fiveConfig = await configFor(variant, 'weekend-lighting', [fiveVariant, ...products.slice(1).map(product => product.variant)]);
        if (process.env.COMBO_PRESENTATION_OUTPUT) {
            for (const [index, product] of products.entries()) {
                const name = ('Fixture ' + index + ' portable individual product with extended weather resistant housing '
                    + 'and carefully labelled packaging for the long order description preview ').repeat(2).slice(0, 244);
                await sequelize.transaction(transaction => product.item.update({ item_name: name }, { transaction }));
            }
        }
        const fiveGuest = await createGuest(fiveConfig);
        const fiveQuote = await guestQuote(fiveGuest);
        assert.equal(fiveQuote.combo_lines[0].components.length, 5);
        const five = await submitGuest(fiveGuest, fiveQuote.quotation_fingerprint, randomUUID());
        const fiveSnapshot = await models.ComboOrderLine.findOne({ where: { order_id: five.data.order.id } });
        assert.equal(fiveSnapshot.snapshot.line_total, '6500.00');
        assert.equal(await models.ComboOrderComponent.count({ where: { order_combo_line_id: fiveSnapshot.id } }), 5);
        await assert.rejects(fiveSnapshot.update({ snapshot: {} }), /immutable/);
        if (process.env.COMBO_PRESENTATION_OUTPUT) {
            const phase9c = require('./fixtures/comboOrderPresentation');
            await phase9c.verify({
                models, origin: checkoutOrigin, request, customerToken: token, address, online, ordinary,
                guestToken, order, registered: registered.order, five: five.data.order, multi: multiOrder.data.order,
                image: mappedImage, dailyOffer: mixed.offer, component: mixed.components[0], products
            });
        }
        if (dist && !presentationOnly) {
            await setStock(mixed.offer, 8);
            const browser = await import(pathToFileURL(path.join(__dirname, 'fixtures', 'comboCheckoutBrowser.mjs')));
            await browser.verifyComboCheckout({
                origin: checkoutOrigin, address,
                createCart: async () => createGuest(await mixedConfig(1), true),
                repriceOrdinary: price => models.ItemPrice.update({ price }, { where: { variant_id: products[2].variant.id } }),
                changeStock: quantity => setStock(mixed.offer, quantity)
            });
            assert.equal((await stockState()).reservations, 0);
        }


        await t.test('combo card checkout and protected stock lifecycle', async cardTest => {
            const cardOrigin = await start(await disposableComboOfferRoutes(models), true, true, true);
            const verify = require('./fixtures/comboCardCheckout');
            await verify({ models, origin: cardOrigin, request, address, account, products,
                combo: mixed, config: await mixedConfig(2), five: variant, fiveConfig, setStock, diagnostic: message => cardTest.diagnostic(message) });
        });
    });

});
