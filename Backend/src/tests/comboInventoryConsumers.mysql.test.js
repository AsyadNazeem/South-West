'use strict';

const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const test = require('node:test');
const proxyquire = require('proxyquire').noCallThru();
const { DataTypes } = require('sequelize');

const socket = process.env.COMBO_TEST_SOCKET;
const database = process.env.COMBO_CONSUMER_DATABASE;

test('ordinary inventory consumers with dedicated stock on disposable MySQL', { skip: !socket || !database }, async t => {
    assert.equal(process.env.NODE_ENV, 'test');
    assert.match(socket, /^\/(?:private\/)?tmp\/sw-combo-db\.[A-Za-z0-9]+\/mysql\.sock$/);
    assert.match(database, /^sw_combo_test_[0-9a-f]{16}$/);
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
    for (const name of ['20261204120000-create-product-url-history',
        '20261205180000-create-merchant-review-and-sync',
        '20261212143000-create-order-stock-reservations',
        '20261217150000-create-combo-offers',
        '20261217162000-add-combo-homepage-placement', '20261217163000-add-combo-variant-image', '20261217165000-add-combo-packaging-weight']) {
        await require(`../migrations/${name}`).up(qi, DataTypes);
    }

    const audit = { recordAuditLog: async () => {} };
    const orderDependencies = {
        '../models': models,
        '../config/paymentAvailability': {
            isPaymentMethodEnabled: method => method === 'cash',
            isPaymentQuoteEnabled: method => method === 'cash'
        },
        '../config/sandboxEmailGate': { sandboxEmailsDisabled: () => true },
        '../services/auditLogService': audit,
        './adminNotificationController': { notifyAdmins: async () => {} },
        '../services/emailService': {
            sendOrderConfirmationEmail() { assert.fail('External mail forbidden'); },
            sendAdminNewOrderEmail() { assert.fail('External mail forbidden'); }
        },
        '../services/invoicePdfService': { getOrderInvoiceAttachment: async () => null },
        '../services/orderEmailImageService': { getOrderEmailImages: async () => new Map() }
    };
    const guest = proxyquire('../controllers/guestCheckoutController', orderDependencies);
    const checkout = proxyquire('../controllers/customerCheckoutController', orderDependencies);
    const cart = proxyquire('../controllers/customerCartController', orderDependencies);
    const adjust = proxyquire('../controllers/inventoryStockController', { '../models': models, '../services/auditLogService': audit });
    const movement = proxyquire('../controllers/inventoryStockMovementController', { '../models': models, '../services/auditLogService': audit });
    const orderStatus = proxyquire('../controllers/orderStatusController', {
        ...orderDependencies,
        '../services/gatewayFinancialGuard': {
            operationForOrderStatus: status => status,
            createGatewayFinancialGuard: () => ({ inspect: async () => ({ allowed: true }) })
        },
        '../services/emailService': {
            sendOrderStatusEmail: async () => {},
            sendDeliveryTrackingEmail: async () => {}
        }
    });
    const service = require('../services/comboStockAllocation').createComboStockAllocationService(models);
    const { readOnlineAvailability } = require('../services/stockAvailability');

    const district = await models.DeliveryDistrict.create({ district_name: 'Colombo', status: 1 });
    const area = await models.DeliveryArea.create({ district_id: district.id, area_name: 'Fixture',
        first_kg_charge: 40, additional_kg_charge: 20, status: 1 });
    await models.StockConfirmationSetting.create({ id: 1, enabled: false, primary_phone: '' });
    const online = await models.InventoryLocation.create({ code: 'ONLINE', name: 'Online', location_type: 'online' });
    const depot = await models.InventoryLocation.create({ code: 'DEPOT', name: 'Depot', location_type: 'warehouse' });
    const secondOnline = await models.InventoryLocation.create({ code: 'ONLINE2', name: 'Online 2', location_type: 'online' });
    const user = await models.User.create({
        email: 'fixture-admin@example.invalid', password_hash: 'unused-fixture-password', email_verified_at: new Date()
    });
    const customer = await models.Customer.create({
        customer_code: 'COMBO-FIXTURE', first_name: 'Fixture', last_name: 'Buyer', email: 'fixture@example.invalid',
        password_hash: 'unused-fixture-password', email_verified_at: new Date()
    });
    const address = { recipient_name: 'Fixture Buyer', phone: '0771234567', address_line_1: 'Fixture Road',
        city: 'Colombo', country: 'Sri Lanka', postal_code: '00800', district_id: district.id, area_id: area.id };
    const saved = await models.CustomerAddress.create({ ...address, customer_id: customer.id });

    async function call(handler, body, { token, params, key } = {}) {
        const req = { body, params, customer: { id: customer.id }, user: { id: user.id }, ip: '127.0.0.1',
            get: header => ({ 'x-guest-checkout-token': token, 'idempotency-key': key })[header.toLowerCase()] };
        const res = { code: 200, status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
        await handler(req, res);
        return res;
    }
    async function product(sku, qty = 50, reserved = 0) {
        const item = await sequelize.transaction(transaction => models.Item.create({
            item_code: sku, item_name: sku, public_id: randomUUID(), slug: sku.toLowerCase(),
            shipping_weight: 0.5, shipping_weight_unit: 'kg'
        }, { transaction }));
        const variant = await models.ItemVariant.create({ item_id: item.id, variant_sku: sku, variant_name: sku });
        const ids = { item_id: item.id, variant_id: variant.id };
        await models.ItemPrice.create({ ...ids, price: 100, price_type: 'selling', currency: 'LKR' });
        const stock = await models.InventoryStock.create({ ...ids, location_id: online.id, quantity_on_hand: qty, quantity_reserved: reserved });
        const offer = await models.ComboOffer.create({ sku, slug: sku.toLowerCase(), name: sku });
        const component = await models.ComboOfferItem.create({ combo_offer_id: offer.id, item_id: item.id, position: 1 });
        const eligible = await models.ComboOfferItemVariant.create({
            ...ids, combo_offer_id: offer.id, combo_offer_item_id: component.id
        });
        return { ids, stock, allocation: { comboOfferId: offer.id, eligibleVariantId: eligible.id, stockId: stock.id } };
    }
    function expect(response, status) {
        assert.equal(response.code, status, JSON.stringify(response.body));
        return response.body;
    }
    const guestBody = { ...address, customer_email: 'guest@example.invalid', payment_method: 'cash' };

    await t.test('variant availability, cart limits, COD quotes and COD deduction', async () => {
        const { ids, stock, allocation } = await product('MAIN', 50, 5);
        await models.InventoryStock.create({ ...ids, location_id: secondOnline.id, quantity_on_hand: 4, quantity_reserved: 1 });
        const availability = () => readOnlineAvailability(models, [ids.variant_id]);
        assert.deepEqual((await availability()).map(row => row.available), [45000n, 3000n]);
        await service.allocate({ ...allocation, quantity: 20, operationKey: 'main-allocation' });
        assert.deepEqual((await availability()).map(row => row.available), [25000n, 3000n]);
        const reports = require('../services/inventoryReportService');
        const report = await reports.getStockSummary({ itemId: ids.item_id, locationId: online.id });
        assert.equal(report.rows[0].quantityOnHand, 50);
        assert.equal(report.rows[0].quantityReserved, 5);
        assert.equal(report.rows[0].quantityAllocated, 20);
        assert.equal(report.rows[0].availableQuantity, 25);
        const feed = proxyquire('../services/merchantCatalog', {
            './merchantOffers': { evaluate: row => ({ variantId: row.variant.id, available: row.stock }) }
        });
        assert.equal((await feed.merchantCatalog()).find(row => row.variantId === ids.variant_id).available, 28);

        expect(await call(guest.createSession, { ...ids, quantity: 29 }), 409);
        expect(await call(cart.addItem, { ...ids, quantity: 29 }), 409);
        expect(await call(cart.addItem, { ...ids, quantity: 25 }), 200);
        const activeCart = await models.Cart.findOne({ where: { customer_id: customer.id, status: 'active' } });
        const line = await models.CartItem.findOne({ where: { cart_id: activeCart.id } });
        expect(await call(cart.updateItem, { quantity: 29 }, { params: { id: line.id } }), 409);

        const { token } = expect(await call(guest.createSession, { ...ids, quantity: 5 }), 201);
        expect(await call(guest.updateGuestCartItem, { ...ids, quantity: 29 }, { token }), 409);
        const quote = expect(await call(guest.quoteGuestCheckout, guestBody, { token }), 200);
        const guestRequest = { ...guestBody, quotation_fingerprint: quote.data.quotation_fingerprint };
        const guestKey = randomUUID();
        const ordered = expect(await call(guest.checkoutGuest, guestRequest, { token, key: guestKey }), 201);
        const replay = expect(await call(guest.checkoutGuest, guestRequest, { token, key: guestKey }), 200);
        assert.equal(replay.data.order.id, ordered.data.order.id);
        const registered = { cart_id: activeCart.id, address_id: saved.id, payment_method: 'cash' };
        expect(await call(checkout.quote, registered), 409);
        expect(await call(checkout.checkout, registered, { key: randomUUID() }), 409);
        expect(await call(cart.updateItem, { quantity: 20 }, { params: { id: line.id } }), 200);
        const { quote: priced } = expect(await call(checkout.quote, registered), 200);
        const registeredOrder = expect(await call(checkout.checkout, {
            ...registered, quotation_fingerprint: priced.quotation_fingerprint
        }, { key: randomUUID() }), 201);
        await stock.reload();
        assert.equal(stock.quantity_on_hand, '25.000');
        assert.equal(stock.quantity_reserved, '5.000');
        assert.equal((await availability())[0].allocated, 20000n);
        assert.equal(await models.InventoryStockMovement.count({ where: { ...ids, movement_type: 'sale' } }), 2);
        const listing = require('../utils/storeProductListingQuery');
        const query = { sequelize, seed: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', limit: 10, filters: { search: 'MAIN', inStock: true } };
        assert.ok((await listing.getEligibleProductPage(query)).some(row => row.id === ids.item_id));
        const satelliteStock = await models.InventoryStock.findOne({ where: { ...ids, location_id: secondOnline.id } });
        await service.allocate({ ...allocation, stockId: satelliteStock.id, quantity: 3, operationKey: 'main-satellite' });
        assert.equal((await listing.getEligibleProductPage(query)).length, 0);

        // The existing COD status transition does not post a physical restock.
        expect(await call(orderStatus.updateOrderStatus, { status: 'cancelled', reason: 'Fixture' },
            { params: { id: registeredOrder.order.id } }), 200);
        await stock.reload();
        assert.equal(stock.quantity_on_hand, '25.000');
        assert.equal((await readOnlineAvailability(models, [ids.variant_id]))[0].allocated, 20000n);

    });

    await t.test('COD submission and allocation cannot both consume the last units', async () => {
        const { ids, stock, allocation } = await product('CODRACE', 30);
        const { token } = expect(await call(guest.createSession, { ...ids, quantity: 25 }), 201);
        const quote = expect(await call(guest.quoteGuestCheckout, guestBody, { token }), 200);
        const [order, allocate] = await Promise.allSettled([
            call(guest.checkoutGuest, { ...guestBody, quotation_fingerprint: quote.data.quotation_fingerprint },
                { token, key: randomUUID() }),
            service.allocate({ ...allocation, quantity: 10, operationKey: 'cod-race' })
        ]);
        assert.equal(order.status, 'fulfilled');
        assert.equal(order.value.code, allocate.status === 'fulfilled' ? 409 : 201, JSON.stringify(order.value.body));
        if (allocate.status === 'rejected') assert.equal(allocate.reason.code, 'INSUFFICIENT_COMBO_STOCK');
        await stock.reload();
        assert.equal((await readOnlineAvailability(models, [ids.variant_id]))[0].valid, true);
    });

    await t.test('ordinary transfers, rollback, counts and physical returns preserve allocation', async () => {
        await secondOnline.update({ is_active: false });
        const { ids, stock, allocation } = await product('TRANSFER', 30);
        const transfer = { ...ids, location_id: online.id, destination_location_id: depot.id,
            quantity: 21, movement_type: 'transfer_out' };
        const [move, allocated] = await Promise.allSettled([
            call(movement.createInventoryStockMovement, transfer),
            service.allocate({ ...allocation, quantity: 10, operationKey: 'transfer-race' })
        ]);
        assert.equal(move.status, 'fulfilled');
        assert.equal(move.value.code, allocated.status === 'fulfilled' ? 400 : 201, JSON.stringify(move.value.body));
        if (allocated.status === 'rejected') {
            assert.equal(allocated.reason.code, 'INSUFFICIENT_COMBO_STOCK');
            await service.allocate({ ...allocation, quantity: 5, operationKey: 'transfer-after-race' });
        }
        const [before] = await readOnlineAvailability(models, [ids.variant_id]);
        const count = await call(adjust.setOnlineStockCount, { ...ids, counted_quantity: Number(before.allocated) / 1000 - 1 });
        expect(count, 409);
        await stock.reload();
        assert.equal(Number(stock.quantity_on_hand) * 1000, Number(before.onHand));

        const destinationBefore = await models.InventoryStock.findOne({ where: { ...ids, location_id: depot.id } });
        const originalCreate = models.InventoryStockMovement.create.bind(models.InventoryStockMovement);
        const failInbound = t.mock.method(models.InventoryStockMovement, 'create', async (values, options) => {
            if (values.movement_type === 'transfer_in') throw new Error('Fixture destination write failure');
            return originalCreate(values, options);
        });
        const originalMovements = await models.InventoryStockMovement.count({ where: ids });
        expect(await call(movement.createInventoryStockMovement, { ...transfer, quantity: 1 }), 500);
        failInbound.mock.restore();
        assert.equal(await models.InventoryStockMovement.count({ where: ids }), originalMovements);
        await stock.reload();
        assert.equal(Number(stock.quantity_on_hand) * 1000, Number(before.onHand));

        const destinationAfter = await models.InventoryStock.findOne({ where: { ...ids, location_id: depot.id } });
        assert.equal(destinationAfter?.quantity_on_hand, destinationBefore?.quantity_on_hand);
        const failedAdjustment = t.mock.method(models.InventoryStockMovement, 'create', async () => {
            throw new Error('Fixture adjustment movement failure');
        });
        expect(await call(adjust.setOnlineStockCount, { ...ids, counted_quantity: Number(before.onHand) / 1000 + 1 }), 500);
        failedAdjustment.mock.restore();
        await stock.reload();
        assert.equal(Number(stock.quantity_on_hand) * 1000, Number(before.onHand));

        expect(await call(movement.createInventoryStockMovement, { ...transfer, quantity: 1 }), 201);
        const pair = await models.InventoryStockMovement.findOne({ where: { ...ids, reference_type: 'inventory_transfer' },
            order: [['id', 'DESC']] });
        assert.equal(pair.movement_type, 'transfer_in');
        assert.equal((await models.InventoryStockMovement.findByPk(pair.reference_id)).movement_type, 'transfer_out');
        for (const movement_type of ['goods_receipt', 'customer_return']) {
            expect(await call(movement.createInventoryStockMovement, {
                ...ids, location_id: online.id, movement_type, quantity: 2
            }), 201);
        }
        const [after] = await readOnlineAvailability(models, [ids.variant_id]);
        assert.equal(after.onHand, before.onHand + 3000n);
        assert.equal(after.allocated, before.allocated);
        assert.equal(after.valid, true);
    });

    await t.test('concurrent ordinary stock count and allocation serialize', async () => {
        const { ids, allocation } = await product('COUNTRACE', 20);
        const [count, allocate] = await Promise.allSettled([
            call(adjust.setOnlineStockCount, { ...ids, counted_quantity: 5 }),
            service.allocate({ ...allocation, quantity: 10, operationKey: 'count-race' })
        ]);
        assert.equal(count.status, 'fulfilled');
        assert.equal(count.value.code, allocate.status === 'fulfilled' ? 409 : 200);
        if (allocate.status === 'rejected') assert.equal(allocate.reason.code, 'INSUFFICIENT_COMBO_STOCK');
        assert.equal((await readOnlineAvailability(models, [ids.variant_id]))[0].valid, true);
    });
});
