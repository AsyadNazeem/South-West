'use strict';
process.env.CHECKOUT_QUOTE_SECRET = require('node:crypto').randomBytes(32).toString('hex');

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

test('two SKUs keep independent cart lines, quantities, stock and signed-in quote prices', async () => {
    const tx = { LOCK: { UPDATE: true }, commit() {}, rollback() {} };
    const transaction = callback => callback ? callback(tx) : tx;
    const rows = [];
    let cashBase = 3900;
    let sellingMissing = false;
    let invalidPayment = null;
    let cashMissing = false;
    let campaignActive = false;
    const setDataValue = function (key, value) { this[key] = value; };
    const item = { id: 166, item_name: 'Fixture', is_active: true, shipping_weight: 1, shipping_weight_unit: 'kg' };
    const cart = { id: 4, items: rows, setDataValue };
    const stock = [{ variant_id: 182, quantity_on_hand: 5, quantity_reserved: 0 },
        { variant_id: 206, quantity_on_hand: 2, quantity_reserved: 0 }];
    const models = {
        StockConfirmationSetting: {
            async findByPk(id) {
                assert.equal(id, 1);

                return {
                    enabled: true,
                    threshold: 50000,
                    primary_phone: '0771234567',
                    primary_whatsapp: true,
                    secondary_phone: null,
                    secondary_whatsapp: false
                };
            }
        },

        sequelize: { transaction },
        Item: { findByPk: () => item },
        ItemVariant: { findOne: ({ where }) => where.item_id === item.id && { id: where.id, item_id: where.item_id, is_active: true } },
        ItemPrice: { findOne: ({ where }) => sellingMissing ? null : ({ price: where.variant_id === 182 ? 4000 : 4300 }) },
        ItemPaymentPrice: { findOne: ({ where }) => {
            assert.equal(where.currency, 'LKR');
            assert.equal(where.payment_method, 'cash');
            assert.ok([182, 206].includes(where.variant_id));
            return cashMissing ? null : { price: invalidPayment ?? methodPrice(where.variant_id, where.payment_method) };
        } },
        Cart: { sequelize: { transaction }, findOne: () => cart, findByPk: () => cart },
        CartItem: {
            findAll: () => rows,
            findOne: ({ where }) => rows.find(row => row.cart_id === where.cart_id && row.variant_id === where.variant_id),
            findByPk: id => rows.find(row => row.id === id),
            create(values) {
                const row = { ...values, id: rows.length + 1, item,
                    variant: { id: values.variant_id, item_id: item.id, is_active: true },
                    setDataValue, update(patch) { Object.assign(this, patch); },
                    destroy() { rows.splice(rows.indexOf(this), 1); }
                };
                rows.push(row);
                return row;
            }
        },
        CustomerAddress: { findOne: () => ({ id: 1, area_id: 1, district_id: 1, phone: '0771234567', postal_code: '00800' }) },
        DeliveryArea: { findOne: () => ({ id: 1 }) }, DeliveryDistrict: { findOne: () => ({ id: 1 }) },
        InventoryLocation: { findAll: () => [{ id: 1 }] },
        InventoryStock: { findAll: ({ where }) => stock.filter(s => [where.variant_id].flat().includes(s.variant_id)) }
    };
    function methodPrice(id, method) {
        const base = { cash: cashBase, card: 4100, koko: 4700, mintpay: 4750 }[method];
        return base + (id === 206 ? 300 : 0);
    }
    const deps = {
        '../models': models,
        '../services/stockConfirmationService': proxyquire('../services/stockConfirmationService', {
            '../models': models,
        }),
        '../services/auditLogService': { recordAuditLog() {} },
        '../services/discountCampaignService': {
            getActiveCampaigns: () => campaignActive ? [{ id: 1, campaign_name: 'Fixture', allow_promo_code: true }] : [],
            campaignTargetsItem: () => true,
            calculateDiscount: (_, price) => ({ discount_amount: 100, discounted_price: price - 100 })
        },
        '../services/prepaidDeliveryPricingService': { calculateDeliveryCharge: () => ({ deliveryCharge: 0 }) }
    };
    const customerCart = proxyquire('../controllers/customerCartController', deps);
    const checkout = proxyquire('../controllers/customerCheckoutController', deps);
    async function call(handler, body, params = {}, expected = 200) {
        const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
        await handler({ customer: { id: 1 }, body, params }, res);
        assert.equal(res.code, expected, JSON.stringify(res.body));
        return res.body;
    }
    for (const variant_id of [182, 206]) await call(customerCart.addItem, { item_id: 166, variant_id, quantity: 1 });
    await call(customerCart.updateItem, { quantity: 2 }, { id: 2 });
    await call(customerCart.updateItem, { quantity: 3 }, { id: 2 }, 409);
    assert.deepEqual(rows.map(r => [r.variant_id, r.quantity, r.unit_price]), [[182, 1, 3900], [206, 2, 4200]]);
    for (const method of ['cash']) {
        const { quote } = await call(checkout.quote, { cart_id: 4, address_id: 1, payment_method: method });
        assert.deepEqual(quote.items.map(r => [r.variant_id, r.quantity, r.unit_price]),
            [[182, 1, methodPrice(182, method)], [206, 2, methodPrice(206, method)]]);
        assert.equal(quote.subtotal, methodPrice(182, method) + 2 * methodPrice(206, method));
    }

    // Disabled providers must not return a checkout quote.
    for (const method of ['card', 'koko', 'mintpay']) {
        const response = await call(
            checkout.quote,
            {
                cart_id: 4,
                address_id: 1,
                payment_method: method
            },
            {},
            400
        );

        assert.match(response.message, /invalid payment method/i);
        assert.equal(response.quote, undefined);
    }

    // Cart reads reprice without saving over the stored price.
    cashBase = 3800;
    campaignActive = true;
    let current = (await call(customerCart.getMyCart, {})).data;
    assert.deepEqual(current.items.map(r => [r.unit_price, r.discounted_unit_price, r.price_changed]),
        [[3800, 3700, true], [4100, 4000, true]]);
    assert.equal(current.discounted_subtotal, 11700);
    assert.deepEqual(rows.map(r => r.unit_price), [3900, 4200]);
    const { quote: discountedQuote } = await call(checkout.quote, { cart_id: 4, address_id: 1, payment_method: 'cash' });
    assert.equal(discountedQuote.subtotal - discountedQuote.discount_amount, current.discounted_subtotal);
    campaignActive = false;
    current = (await call(customerCart.getMyCart, {})).data;
    assert.equal(current.discounted_subtotal, 12000);
    cashMissing = true;
    current = (await call(customerCart.getMyCart, {})).data;
    assert.deepEqual(current.items.map(r => r.unit_price), [4000, 4300]);
    cashMissing = false;
    for (const value of ['0.00', '-1.00', '1.001']) {
        invalidPayment = value;
        await call(customerCart.addItem, { item_id: 166, variant_id: 182, quantity: 1 }, {}, 409);
        await call(customerCart.updateItem, { quantity: 2 }, { id: 1 }, 409);
        current = (await call(customerCart.getMyCart, {})).data;
        assert.equal(current.pricing_available, false);
        assert.equal(current.discounted_subtotal, null);
        assert.equal(current.items[0].unit_price, null);
        assert.equal(current.items[0].pricing_error, 'INVALID_PAYMENT_PRICE');
    }
    invalidPayment = null;
    rows[0].variant.is_active = false;
    current = (await call(customerCart.getMyCart, {})).data;
    assert.equal(current.items[0].pricing_error, 'INVALID_VARIANT');
    assert.equal(current.items[1].pricing_available, true);
    assert.equal(current.discounted_subtotal, null);
    rows[0].variant.is_active = true;
    rows[0].variant.item_id = 999;
    current = (await call(customerCart.getMyCart, {})).data;
    assert.equal(current.items[0].pricing_error, 'INVALID_VARIANT');
    rows[0].variant.item_id = 166;
    sellingMissing = true;
    await call(customerCart.updateItem, { quantity: 2 }, { id: 1 }, 409);
    current = (await call(customerCart.getMyCart, {})).data;
    assert.equal(current.items[0].pricing_error, 'INVALID_SELLING_PRICE');
    await call(customerCart.removeItem, {}, { id: 1 });
    assert.equal(rows.length, 1);
});

test('guest cart, method-specific quotes and simulated order agree for two SKUs of the same item', async () => {
    const item = { id: 166, item_name: 'Fixture headset', is_active: true, shipping_weight: 1, shipping_weight_unit: 'kg' };
    const update = function (patch) { Object.assign(this, patch); };
    const session = { id: 1, expires_at: Date.now() + 60000, cart_items: [], update };
    const tx = { LOCK: { UPDATE: true, SHARE: true }, commit() {}, rollback() {} };
    const orderLines = [];
    const reservations = [];
    const fixtureStock = [182, 206].map(id => ({
        id, variant_id: id, location_id: 3, quantity_on_hand: id === 182 ? 5 : 2, quantity_reserved: 0, update
    }));
    const prices = { cash: 3900, card: 4120, koko: 4650, mintpay: 4780 };
    let missing = false;
    let sellingMissing = false;
    let invalidPayment = null;
    let cardEnabled = false;
    const models = {
        StockConfirmationSetting: {
            async findByPk(id) {
                assert.equal(id, 1);

                return {
                    enabled: true,
                    threshold: 4000,
                    primary_phone: '0771234567',
                    primary_whatsapp: true,
                    secondary_phone: null,
                    secondary_whatsapp: false
                };
            }
        },

        sequelize: {
            transaction: callback => callback ? callback(tx) : tx,
            async query(sql, options) {
                assert.match(sql, /INSERT INTO order_stock_reservations/);
                assert.equal(options.transaction, tx);
                reservations.push(options.replacements);
            }
        },
        GuestCheckoutSession: { findOne: () => ({
            ...session, cart_items: structuredClone(session.cart_items), update: patch => Object.assign(session, patch)
        }) },
        GuestCheckoutIdempotency: { findOne: () => null, create: () => ({ update }) },
        Item: { findByPk: () => item },
        ItemVariant: { findOne: ({ where }) => ({ id: where.id, item_id: where.item_id, is_active: true, variant_name: 'SKU ' + where.id }) },
        ItemPrice: { findOne: ({ where }) => {
            assert.ok([182, 206].includes(where.variant_id));
            assert.equal(where.currency, 'LKR');
            return sellingMissing ? null : { price: where.variant_id === 182 ? 4000 : 4300 };
        } },
        ItemPaymentPrice: { findOne({ where }) {
            assert.ok([182, 206].includes(where.variant_id));
            assert.equal(where.currency, 'LKR');
            assert.equal(where.item_id, item.id);
            return missing ? null : { price: invalidPayment ?? (prices[where.payment_method] + (where.variant_id === 206 ? 300 : 0)) };
        } },
        DeliveryArea: { findOne: () => ({ id: 1 }) }, DeliveryDistrict: { findOne: () => ({ id: 1 }) },
        InventoryLocation: { findAll: () => [{ id: 3 }] },
        InventoryStock: { findAll: ({ where }) => fixtureStock.filter(s => [where.variant_id].flat().includes(s.variant_id)) },
        Order: { create: values => ({ id: 1, ...values }) },
        Payment: { create: values => values }, OrderItem: { create: values => orderLines.push(values) },
        OrderAddress: { create() {} }, Invoice: { create() {} }, InventoryStockMovement: { create() {} }
    };
    const availability = require('../config/paymentAvailability');
    const sandbox = {
    ...require('./fixtures/localPayableSandbox'),
        NODE_ENV: 'development', DB_HOST: 'localhost', DB_NAME: 'south_west',
        PAYABLE_ENABLED: 'true', PAYABLE_APPLICATION_ENABLED: 'true',
        PAYABLE_SDK_ENABLED: 'true', PAYABLE_ENVIRONMENT: 'sandbox'
    };
    const paymentEnv = () => ({ ...sandbox, PAYABLE_SANDBOX_CHECKOUT_ENABLED: String(cardEnabled) });
    const guest = proxyquire('../controllers/guestCheckoutController', {
        '../config/paymentAvailability': {
            isPaymentMethodEnabled: method => availability.isPaymentMethodEnabled(method, paymentEnv()),
            isPaymentQuoteEnabled: method => availability.isPaymentQuoteEnabled(method, paymentEnv())
        },
        '../models': models,
        '../services/stockConfirmationService': proxyquire('../services/stockConfirmationService', {
            '../models': models,
        }),
        '../services/auditLogService': { recordAuditLog() {} },
        './adminNotificationController': { notifyAdmins() {} },
        '../services/emailService': { sendOrderConfirmationEmail() {}, sendAdminNewOrderEmail() {} },
        '../services/invoicePdfService': { getOrderInvoiceAttachment() {} },
        '../services/orderEmailImageService': { getOrderEmailImages: async () => new Map() },
        '../services/prepaidDeliveryPricingService': { calculateDeliveryCharge: () => ({ deliveryCharge: 0 }) },
        '../services/discountCampaignService': {
            getActiveCampaigns: () => [{ id: 1 }], campaignTargetsItem: () => true,
            calculateDiscount: (_, price) => ({ discount_amount: price / 10, discounted_price: price * 0.9 })
        }
    });
    async function call(handler, body, expected = 200, errorPattern = /invalid payment method/i) {
        const res = { status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
        await handler({ body, get: () => 'a'.repeat(64) }, res);
        assert.equal(res.code, expected, JSON.stringify(res.body));

        if (expected === 400) {
            assert.match(
                res.body.message,
                errorPattern
            );
            assert.equal(res.body.data, undefined);
        }

        return res.body.data;
    }
    const address = { recipient_name: 'Fixture Customer', postal_code: '00800', customer_email: 'fixture@example.invalid', phone: '0771234567',
        address_line_1: 'Test', city: 'Test', district_id: 1, area_id: 1 };
    for (const variant_id of [182, 206]) await call(guest.addGuestCartItem, { item_id: 166, variant_id, quantity: 1 });
    await call(guest.updateGuestCartItem, { item_id: 166, variant_id: 206, quantity: 2 });
    await call(guest.updateGuestCartItem, { item_id: 166, variant_id: 206, quantity: 3 }, 409);
    const cartData = await call(guest.getGuestCart, {});
    assert.deepEqual(cartData.items.map(row => [row.variant_id, row.unit_price, row.discounted_price]),
        [[182, 3900, 3510], [206, 4200, 3780]]);
    for (const handler of [guest.quoteGuestCheckout, guest.checkoutGuest]) {
        await call(handler, { ...address, payment_method: 'card' }, 400);
        sellingMissing = true;
        await call(handler, { ...address, payment_method: 'cash' }, 409);
        sellingMissing = false;
        for (const value of ['0.00', '-1.00', '1.001']) {
            invalidPayment = value;
            await call(handler, { ...address, payment_method: 'cash' }, 409);
        }
        invalidPayment = null;
        assert.equal(orderLines.length, 0);
    }
    await call(guest.quoteGuestCheckout, { ...address, phone: '07712' }, 400, /valid Sri Lankan phone/i);
    await call(guest.checkoutGuest, { ...address, postal_code: 800 }, 400, /five-digit/i);
    await call(guest.checkoutGuest, { ...address, postal_code: '99999' }, 400, /could not be found/i);
    await call(guest.checkoutGuest, {
        ...address,
        billing_same_as_shipping: false,
        billing_address: { ...address, country: 'Sri Lanka', postal_code: 'bad' }
    }, 400, /billing address.*five-digit/i);
    assert.equal(orderLines.length, 0);
    cardEnabled = true;
    let lastQuote;
    for (const payment_method of ['cash', 'card']) {
        const price = prices[payment_method];
        lastQuote = await call(guest.quoteGuestCheckout, { ...address, payment_method });
        assert.deepEqual(lastQuote.items.map(row => [row.variant_id, row.unit_price, row.quantity]),
            [[182, price, 1], [206, price + 300, 2]]);
        assert.equal(lastQuote.total_amount, (price + 2 * (price + 300)) * 0.9);
    }
    // Disabled providers must be rejected for both
    // quotation and order creation.
    for (const payment_method of ['koko', 'mintpay']) {
        await call(
            guest.quoteGuestCheckout,
            { ...address, payment_method },
            400
        );

        await call(
            guest.checkoutGuest,
            { ...address, payment_method },
            400
        );

        assert.equal(orderLines.length, 0);
    }

    // Preserve missing payment-price validation using Card.
    missing = true;
    await call(guest.quoteGuestCheckout, { ...address, payment_method: 'card' }, 409);
    await call(guest.checkoutGuest, { ...address, payment_method: 'card' }, 409);
    assert.equal(orderLines.length, 0);
    const cashFallback = await call(guest.quoteGuestCheckout, { ...address, payment_method: 'cod' });
    assert.deepEqual(cashFallback.items.map(row => row.unit_price), [4000, 4300]);
    missing = false;
    const policy = lastQuote.stock_confirmation;
    assert.equal(policy.required, true);
    assert.match(policy.confirmation_key, /^[a-f0-9]{64}$/);
    const result = await call(guest.checkoutGuest, {
        ...address,
        payment_method: 'card',
        quotation_fingerprint:lastQuote.quotation_fingerprint,
        billing_same_as_shipping: false,
        billing_address: { ...address, country: 'Sri Lanka', phone: '+94 11 234 5678' },
        stock_confirmation: { acknowledged: true, confirmation_key: policy.confirmation_key }
    }, 201);
    assert.deepEqual(orderLines.map(row => [row.variant_id, row.unit_price, row.quantity]), [[182, 4120, 1], [206, 4420, 2]]);
    assert.equal(result.order.total_amount, lastQuote.total_amount);
    assert.equal(result.payment.amount, lastQuote.total_amount);
    assert.deepEqual(reservations.map(row => [row.stockId, row.quantity]), [[182, 1], [206, 2]]);
    assert.deepEqual(fixtureStock.map(stock => [stock.quantity_on_hand, stock.quantity_reserved]), [[5, 1], [2, 2]]);
});
