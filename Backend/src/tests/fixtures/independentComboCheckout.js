'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const inventory = require('../../services/comboInventory');
const migration = require('../../migrations/20261217172000-create-independent-combo-inventory');
const { simulatedGateway } = require('./comboCardCheckout');
const { prepareReservations, reacquireReservations } = require('../../services/gatewayStockReservationService');

module.exports = async function verify({ models, origin, request, account, configFor, mixed, mixedVariants, products, diagnostic }) {
    const { sequelize } = models;
    const qi = sequelize.getQueryInterface();
    await assert.rejects(migration.up(qi), /Review legacy combo inventory ownership/);
    // This is a disposable pre-cutover fixture. No orders or events exist.
    await models.ComboStockAllocation.update({ available_quantity: 0 }, { where: {} });
    await migration.up(qi);
    await assert.rejects(models.ComboStockAllocation.update({ available_quantity: 1 }, { where: {} }), /Legacy combo allocations are closed/);
    const record = await models.User.create({ email: 'independent-stock@example.invalid', password_hash: 'unused', email_verified_at: new Date() });
    const role = await models.Role.create({ name: 'Independent test operator' });
    await models.Permission.bulkCreate([{ name: 'inventory.view', module: 'inventory' }, { name: 'inventory.update', module: 'inventory' }],
        { ignoreDuplicates: true });
    await role.setPermissions(await models.Permission.findAll({ where: { name: ['combo_offers.view', 'combo_offers.update', 'inventory.view', 'inventory.update'] } }));
    await record.addRole(role);
    const token = require('../../utils/jwt').generateToken({ userId: record.id });
    await models.UserSession.create({ user_id: record.id, refresh_token_hash: require('../../services/authService').hashSessionToken(token),
        expires_at: new Date(Date.now() + 3600000) });

    const id = mixed.offer.id;
    const root = '/admin/combo-offers/' + id;
    const check = async (onHand, reserved) =>
        assert.deepEqual((await inventory.balances(models, [id])).get(String(id)), { onHand, reserved, available: onHand - reserved });
    const change = (operation, quantity, status = 200, key = randomUUID()) => request('POST', root + '/stock/adjustments', {
        origin, token, status, data: { operation, quantity, reason: 'Independent fixture adjustment', operation_key: key }
    });
    await check(0, 0);
    const key = randomUUID();
    await change('add', 5, 200, key);
    await change('add', 5, 200, key);
    await change('add', 4, 409, key);
    await change('remove', 6, 409);
    await change('remove', 1);
    await change('set', 6);
    await Promise.all([change('add', 2), change('remove', 1)]);
    await check(7, 0);
    const history = (await request('GET', root + '/stock/events', { origin, token })).data;
    assert.deepEqual(history.slice(0, 4).map(row => row.operation), ['initial', 'add', 'remove', 'set']);
    await assert.rejects(sequelize.query('UPDATE combo_inventory_movements SET reason=reason'), /append-only/);

    // Neither of the selected component variants has available normal stock.
    await models.InventoryStock.update({ quantity_on_hand: 0 }, {
        where: { variant_id: [...products.slice(0, 2).map(product => product.variant.id), ...mixedVariants.map(row => row.id)] }
    });
    const snapshot = async () => (await sequelize.query('SELECT id,quantity_on_hand,quantity_reserved FROM inventory_stock ORDER BY id'))[0];
    const local = await snapshot();
    const district = await models.DeliveryDistrict.create({ district_name: 'Colombo', status: 1 });
    const area = await models.DeliveryArea.create({ district_id: district.id, area_name: 'Independent Fixture',
        first_kg_charge: 40, additional_kg_charge: 20, status: 1 });
    await models.StockConfirmationSetting.create({ id: 1, enabled: false, primary_phone: '' });
    await models.PrepaidDeliverySetting.create({ id: 1, colombo_first_kg_charge: 40, outside_colombo_first_kg_charge: 100,
        additional_kg_charge: 20 });
    const address = { recipient_name: 'Independent Fixture', customer_email: 'combo@example.invalid',
        phone: '0771234567', address_line_1: 'Fixture Road', city: 'Colombo', country: 'Sri Lanka', postal_code: '00800',
        district_id: district.id, area_id: area.id, billing_same_as_shipping: true };
    const standard = await configFor(mixed, 'two-stop-kit', products.map(product => product.variant), 2);
    const alternate = await configFor(mixed, 'two-stop-kit', mixedVariants, 1);
    const api = (route, options) => request('POST', route, { origin, ...options });
    const create = async (configs, ordinary) => {
        let guestToken;
        if (ordinary) guestToken = (await api('/guest-checkout/session', { data: ordinary, status: 201 })).token;
        for (const data of configs) {
            const result = await api('/store/combo-offers/cart/guest', { guestToken, data });
            guestToken ??= result.token;
        }
        return guestToken;
    };
    const quote = (guestToken, method) => api('/guest-checkout/quote', {
        guestToken, data: { ...address, payment_method: method }
    });
    const submit = (guestToken, method, fingerprint, key, status = 201) => api('/guest-checkout', {
        guestToken, key, status, data: { ...address, payment_method: method, quotation_fingerprint: fingerprint }
    });
    const place = async (method, options, ordinary) => {
        const guest = await create(options, ordinary);
        const { data } = await quote(guest, method);
        const key = randomUUID();
        const { data: { order } } = await submit(guest, method, data.quotation_fingerprint, key);
        assert.equal((await submit(guest, method, data.quotation_fingerprint, key, 200)).data.order.id, order.id);
        return order;
    };

    const cod = await place('cash', [standard, alternate]);
    await check(4, 0);
    assert.deepEqual(await snapshot(), local);
    assert.equal(await models.InventoryStockMovement.count({ where: { reference_type: 'order', reference_id: cod.id } }), 0);
    const comboLines = await models.ComboOrderLine.findAll({ where: { order_id: cod.id } });
    assert.equal(comboLines.length, 2);
    assert.ok(comboLines.every(line => line.snapshot.stock_model === 'independent'));
    const mixedOrder = await place('cash', [alternate], { item_id: products[2].item.id, variant_id: products[2].variant.id, quantity: 1 });
    await check(3, 0);
    assert.equal(await models.InventoryStockMovement.count({ where: { reference_type: 'order', reference_id: mixedOrder.id } }), 1);

    const gateway = await simulatedGateway(models);
    const physical = await snapshot();
    const card = await place('card', [standard]);
    await check(3, 2);
    await change('set', 1, 409);
    const attempt = await gateway.fixture(card);
    const success = await gateway.evidence(attempt, '1');
    assert.equal((await gateway.service.settle(success)).status, 'settled');
    assert.equal((await gateway.service.settle(success)).alreadySettled, true);
    await check(1, 0);
    assert.deepEqual(await snapshot(), physical);
    const invoice = await models.Invoice.findOne({ where: { order_id: card.id } });
    assert.equal(invoice.status, 'paid');
    assert.equal(Number(invoice.total_amount), Number(card.total_amount));

    const failed = await place('card', [alternate]);
    const failureAttempt = await gateway.fixture(failed);
    const failure = await gateway.evidence(failureAttempt, '2');
    assert.equal((await gateway.service.settle(failure)).status, 'provider_attempt_failed');
    await check(1, 1);
    assert.equal((await gateway.service.recoverTerminalFailure(failure, 1)).status, 'released');
    assert.equal((await gateway.service.recoverTerminalFailure(failure, 1)).alreadyReleased, true);
    await check(1, 0);
    assert.equal((await gateway.service.settle(await gateway.evidence(failureAttempt, '1'))).status, 'needs_reconciliation');
    await assert.rejects(sequelize.transaction(async transaction => {
        const prepared = await prepareReservations({ models, order: failed, transaction, allowReleased: true });
        assert.ok(Array.isArray(prepared), String(prepared));
        await reacquireReservations({ models, prepared, transaction });
        throw new Error('Independent transaction rollback');
    }), /Independent transaction rollback/);
    await check(1, 0);

    const carts = await Promise.all([create([alternate]), create([alternate])]);
    const fingerprints = await Promise.all(carts.map(async cart => (await quote(cart, 'cash')).data.quotation_fingerprint));
    const purchases = await Promise.allSettled(carts.map((cart, index) => submit(cart, 'cash', fingerprints[index], randomUUID())));
    assert.equal(purchases.filter(result => result.status === 'fulfilled').length, 1);
    const rejected = purchases.find(result => result.status === 'rejected');
    assert.equal(rejected.reason.actual, 409);
    await check(0, 0);
    assert.deepEqual(await snapshot(), physical);
    assert.equal(await sequelize.transaction(transaction =>
        prepareReservations({ models, order: failed, transaction, allowReleased: true })),
    'COMBO_INVENTORY_RECONCILIATION_REQUIRED');
    await change('add', 2);
    const originalGuest = await create([], { item_id: products[2].item.id, variant_id: products[2].variant.id, quantity: 1 });
    const guestDirect = await api('/store/combo-offers/checkout/guest', { guestToken: originalGuest, data: alternate });
    const directToken = guestDirect.checkout_url.split('/').at(-1);
    assert.match(directToken, /^[a-f0-9]{64}$/);
    assert.notEqual(directToken, originalGuest);
    const quotedGuest = await quote(directToken, 'cash');
    assert.equal(quotedGuest.data.items.length, 0);
    await submit(directToken, 'cash', quotedGuest.data.quotation_fingerprint, randomUUID());
    assert.equal((await request('GET', '/guest-checkout/session', { origin, guestToken: originalGuest })).data.items.length, 1);
    await check(1, 0);

    const buyer = await account('INDEPENDENT-DIRECT');
    const outsider = await account('INDEPENDENT-OUTSIDER');
    const delivery = await models.CustomerAddress.create({ ...address, customer_id: buyer.customer.id, is_default: true });
    const purchase = { item_id: products[2].item.id, variant_id: products[2].variant.id, quantity: 1 };
    await api('/customer-cart/items', { token: buyer.token, data: purchase });
    const registeredDirect = await api('/store/combo-offers/checkout/customer', { token: buyer.token, data: alternate });
    const checkout_token = registeredDirect.checkout_url.split('/').at(-1);
    const data = { checkout_token, address_id: delivery.id, payment_method: 'card' };
    await api('/customer-checkout/quote', { token: outsider.token, data, status: 410 });
    const { quote: registered } = await api('/customer-checkout/quote', { token: buyer.token, data });
    assert.equal(registered.items.length, 0);
    assert.equal(registered.combo_lines.length, 1);
    const { order: registeredOrder } = await api('/customer-checkout', { token: buyer.token, key: randomUUID(), status: 201,
        data: { ...data, quotation_fingerprint: registered.quotation_fingerprint } });
    assert.equal((await models.Order.findByPk(registeredOrder.id)).customer_id, buyer.customer.id);
    assert.equal(Number(registeredOrder.total_amount), registered.total_amount);
    await check(1, 1);
    const registeredAttempt = await gateway.fixture(registeredOrder);
    assert.equal((await gateway.service.settle(await gateway.evidence(registeredAttempt, '1'))).status, 'settled');
    await check(0, 0);
    const normalCart = await models.Cart.findOne({ where: { customer_id: buyer.customer.id, status: 'active' } });
    assert.equal(await models.CartItem.count({ where: { cart_id: normalCart.id } }), 1);
    assert.deepEqual(await snapshot(), physical);

    if (process.env.COMBO_CUSTOMER_DIST && process.env.COMBO_PRESENTATION_ADMIN_DIST) {
        await change('add', 2);
        for (const slug of ['camping-essentials', 'weekend-lighting']) {
            const offer = await models.ComboOffer.findOne({ where: { slug } });
            assert.ok(offer, `Missing browser fixture: ${slug}`);

            // Restore homepage placement after the catalogue empty-state test.
            await offer.update({ show_on_homepage: true });

            await inventory.adjust(models, offer.id, {
                operation: 'add', quantity: 1, reason: 'Responsive catalogue fixture', operation_key: randomUUID()
            }, record.id);
        }
        const browser = await import('./independentComboBrowser.mjs');
        const ordinaryProduct = await models.Item.findOne({
            where: { slug: 'fixture-product-2' },
            attributes: ['slug', 'public_id']
        });
        assert.ok(ordinaryProduct?.public_id);
        const ordinaryProductPath = `/product/${ordinaryProduct.slug}-${ordinaryProduct.public_id}`;
        await browser.verify({ origin, token, id, ordinaryProductPath });
    }

    diagnostic('Independent stock reconciled through adjustments, mixed COD, signed success, terminal release and final-stock contention.');
};
