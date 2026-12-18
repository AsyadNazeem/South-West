'use strict';
process.env.CHECKOUT_QUOTE_SECRET = require('node:crypto').randomBytes(32).toString('hex');

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function createHarness(options = {}) {
    const calls = {
        priceQueries: [],
        orderItems: [],
        stockMovements: [],
        orderCreated: false,
        transactionsStarted: 0
    };

    const transaction = {
        LOCK: { UPDATE: 'UPDATE' },
        finished: undefined,

        async commit() {
            this.finished = 'commit';
        },

        async rollback() {
            this.finished = 'rollback';
        }
    };

    const variantPrice = options.variantPrice === undefined
        ? { id: 91, price: '1200.00' }
        : options.variantPrice;

    const parentPrice = options.parentPrice === undefined
        ? { id: 81, price: '1000.00' }
        : options.parentPrice;

    const stock = {
        variant_id: 9,
        location_id: 3,
        quantity_on_hand: 15,
        quantity_reserved: 0,
        is_active: true,

        async update(values, config) {
            Object.assign(this, values);
            calls.stockUpdateTransaction = config.transaction;
        }
    };

    const cart = {
        id: 20,
        status: 'active',

        async update(values, config) {
            Object.assign(this, values);
            calls.cartUpdateTransaction = config.transaction;
        }
    };

    const idempotencyRecord = {
        order_id: null,

        async update(values, config) {
            Object.assign(this, values);
            calls.idempotencyUpdateTransaction = config.transaction;
        }
    };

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

        sequelize: {
            async transaction() {
                calls.transactionsStarted += 1;
                return transaction;
            }
        },

        CheckoutIdempotency: {
            async create(values, config) {
                calls.idempotencyValues = values;

                assert.equal(config.transaction, transaction);

                if (options.duplicateIdempotencyKey) {
                    const error = new Error('Duplicate idempotency key');
                    error.original = { code: 'ER_DUP_ENTRY' };
                    throw error;
                }

                return idempotencyRecord;
            },

            async findOne() {
                return options.existingIdempotencyRecord ?? null;
            }
        },

        Cart: {
            async findOne() {
                return cart;
            }
        },

        CartItem: {
            async findAll() {
                return [{
                    cart_id: 20,
                    item_id: 4,
                    variant_id: 9,
                    quantity: options.quantity ?? 2
                }];
            }
        },

        Item: {
            async findByPk() {
                return {
                    id: 4,
                    item_name: 'USB Cable',
                    is_active: true,
                    shipping_weight: 200,
                    shipping_weight_unit: 'g'
                };
            }
        },

        ItemVariant: {
            async findOne({ where }) {
                calls.variantQuery = where;

                if (options.variantMissing) {
                    return null;
                }

                const variant = {
                    id: 9,
                    variant_name: 'Cable 2m',
                    item_id: options.variantBelongsToWrongItem ? 99 : 4,
                    is_active: true
                };

                // Simulate Sequelize's WHERE filtering in the database.
                if (
                    Number(where.id) !== variant.id ||
                    Number(where.item_id) !== variant.item_id ||
                    where.is_active !== variant.is_active
                ) {
                    return null;
                }

                return variant;
            }
        },

        ItemPrice: {
            async findOne({ where, transaction: queryTransaction }) {
                calls.priceQueries.push({
                    variant_id: where.variant_id,
                    transaction: queryTransaction
                });

                assert.equal(queryTransaction, transaction);

                return where.variant_id === 9
                    ? variantPrice
                    : parentPrice;
            }
        },

        // Payment-method-specific price override.
        // Return null to use the normal selling price.
        ItemPaymentPrice: {
            async findOne(query) {
                assert.equal(query.transaction, transaction);
                assert.deepEqual(query.where, { item_id: 4, variant_id: 9,
                    payment_method: options.method ?? 'cash', currency: 'LKR', is_active: true });
                assert.deepEqual(query.order, [['id', 'DESC']]);
                return options.paymentPrice ?? null;
            }
        },

        CustomerAddress: {
            async findOne() {
                return {
                    id: 7,
                    customer_id: 12,
                    address_type: 'shipping',
                    area_id: 5,
                    district_id: 2,
                    recipient_name: 'Test Customer',
                    phone: '0771234567',
                    address_line_1: '10 Test Road',
                    address_line_2: null,
                    city: 'Colombo',
                    state: 'Western',
                    postal_code: options.postalCode ?? '00800',
                    country: 'Sri Lanka'
                };
            }
        },

        DeliveryArea: {
            async findOne() {
                return {
                    id: 5,
                    district_id: 2,
                    status: 1,
                    first_kg_charge: 300,
                    additional_kg_charge: 100
                };
            }
        },

        DeliveryDistrict: {
            async findOne() {
                return {
                    id: 2,
                    status: 1
                };
            }
        },

        InventoryLocation: {
            async findAll() {
                return [{
                    id: 3,
                    location_type: 'online',
                    is_active: true
                }];
            }
        },

        InventoryStock: {
            async findAll() {
                if (options.noStock) {
                    return [];
                }

                stock.quantity_on_hand = options.availableStock ?? 15;
                stock.quantity_reserved = 0;

                return [stock];
            }
        },

        InventoryStockMovement: {
            async create(values, config) {
                calls.stockMovements.push(values);

                assert.equal(config.transaction, transaction);

                return values;
            }
        },

        Order: {
            async create(values, config) {
                calls.orderCreated = true;
                calls.orderValues = values;

                assert.equal(config.transaction, transaction);

                return {
                    id: 50,
                    order_number: values.order_number,
                    status: values.status,
                    payment_status: values.payment_status
                };
            },

            async findOne() {
                return null;
            }
        },

        OrderItem: {
            async create(values, config) {
                if (options.failOrderItemCreate) {
                    throw new Error('Simulated order-item insert failure');
                }

                calls.orderItems.push(values);

                assert.equal(config.transaction, transaction);

                return values;
            }
        },

        OrderAddress: {
            async create(values, config) {
                assert.equal(config.transaction, transaction);
                return values;
            }
        },

        Delivery: {
            async create(values, config) {
                assert.equal(config.transaction, transaction);
                return values;
            }
        },

        Payment: {
            async create(values, config) {
                assert.equal(config.transaction, transaction);
                return values;
            },

            async findOne() {
                return null;
            }
        },

        Invoice: {
            async create(values, config) {
                calls.invoiceValues = values;
                assert.equal(config.transaction, transaction);
                return values;
            }
        }
    };

    const controller = proxyquire(
        '../controllers/customerCheckoutController',
        {
            '../models': models,
            '../services/prepaidDeliveryPricingService': proxyquire('../services/prepaidDeliveryPricingService', {
                '../models': { PrepaidDeliverySetting: { findByPk: async () => ({
                    colombo_first_kg_charge: 220, outside_colombo_first_kg_charge: 240, additional_kg_charge: 80
                }) } }
            }),
            ...(options.paymentAvailability ? { '../config/paymentAvailability': options.paymentAvailability } : {}),
            '../services/stockConfirmationService': proxyquire('../services/stockConfirmationService', {
                '../models': models,
            }),

            '../controllers/adminNotificationController': {
                async notifyAdmins() {}
            },

            '../services/auditLogService': {
                async recordAuditLog(values) {
                    calls.auditEntries ??= [];
                    calls.auditEntries.push(values);
                }
            },

            '../services/emailService': {
                async sendOrderConfirmationEmail(details) {
                    calls.customerEmails = (calls.customerEmails || 0) + 1;
                    calls.customerEmailDetails = details;
                },
                async sendAdminNewOrderEmail(details) {
                    calls.adminEmails = (calls.adminEmails || 0) + 1;
                    calls.adminEmailDetails = details;
                }
            },

            '../services/invoicePdfService': {
                async getOrderInvoiceAttachment(orderId) {
                    calls.invoiceAttachmentOrderId = orderId;
                    return {
                        filename: 'SouthWest-Invoice-SWI-TEST-Draft.pdf',
                        content: Buffer.from('%PDF-test'),
                        contentType: 'application/pdf',
                        documentStatus: 'draft'
                    };
                }
            },

            '../services/discountCampaignService': {
                async getActiveCampaigns(now, tx) {
                    assert.equal(tx, transaction);
                    calls.pricingNow = now;
                    return options.campaigns ?? [];
                },

                campaignTargetsItem() { return true; },

                calculateDiscount(campaign, price) {
                    const amount = Math.min(price, campaign.amount);
                    return { discount_amount: amount, discounted_price: price - amount,
                        discount_percentage: Number((amount / price * 100).toFixed(2)) };
                }
            },

            '../services/promotionService': {
                async loadValidPromotion() {
                    return null;
                },

                calculatePromotionDiscount(promotion, items) {
                    calls.promotionItems = items;
                    return {
                        discountAmount: 0,
                        discount_amount: 0
                    };
                }
            }
        }
    );

    const checkout = controller.checkout;

    const req = {
        customer: { id: 12 },

        body: {
            cart_id: 20,
            address_id: 7,
            payment_method: 'cash'
        },

        ip: '127.0.0.1',

        get(name) {
            if (name === 'Idempotency-Key') {
                return options.idempotencyKey
                    ?? 'variant-checkout-test-001';
            }

            if (name === 'user-agent') {
                return 'node-test';
            }

            return undefined;
        }
    };

    const res = {
        statusCode: null,
        body: null,

        status(code) {
            this.statusCode = code;
            return this;
        },

        json(body) {
            this.body = body;
            return this;
        }
    };

    return {
        quote: controller.quote,
        checkout: async (request,response) => {
            if (request.body.quotation_fingerprint === undefined) {
                const preview=createHarness(options);
                await preview.quote(request,preview.res);
                request.body.quotation_fingerprint=preview.res.body?.quote?.quotation_fingerprint;
            }
            return checkout(request,response);
        },
        req,
        res,
        calls,
        transaction,
        stock
    };
}

test(
    'checkout prefers a valid variant-specific price over the parent price',
    async () => {
        const h = createHarness({
            variantPrice: { id: 91, price: '1200.00' },
            parentPrice: { id: 81, price: '1000.00' }
        });

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 201);
        assert.equal(h.calls.priceQueries.length, 1);
        assert.equal(h.calls.priceQueries[0].variant_id, 9);
        assert.equal(h.calls.orderItems[0].unit_price, 1200);
        assert.equal(h.calls.invoiceValues.status, 'draft');
        assert.equal(h.calls.orderValues.normal_delivery_amount, 300);
        assert.equal(h.calls.orderValues.additional_shipping_amount, 0);
    }
);

test(
    'checkout rejects missing variant price without parent fallback',
    async () => {
        const h = createHarness({
            variantPrice: null,
            parentPrice: { id: 81, price: '1000.00' }
        });

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 409);
        assert.deepEqual(h.calls.priceQueries.map(query => query.variant_id), [9]);
        assert.equal(h.calls.orderCreated, false);
        assert.equal(h.transaction.finished, 'rollback');
    }
);

test(
    'checkout rejects the variant when it belongs to another item',
    async () => {
        const h = createHarness({
            variantBelongsToWrongItem: true
        });

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 409);
        assert.match(h.res.body.message, /variant/i);
        assert.equal(h.calls.orderCreated, false);
        assert.equal(h.transaction.finished, 'rollback');
    }
);

test('checkout rejects a missing selling price', async () => {
    const h = createHarness({
        variantPrice: null,
        parentPrice: null
    });

    await h.checkout(h.req, h.res);

    assert.equal(h.res.statusCode, 409);
assert.match(
    h.res.body.message,
    /valid price|selling price/i
);
    assert.equal(h.calls.orderCreated, false);
    assert.equal(h.transaction.finished, 'rollback');
});

test(
    'checkout validates and deducts stock for the selected variant',
    async () => {
        const h = createHarness({
            quantity: 3,
            availableStock: 10,
            variantPrice: { id: 91, price: '1200.00' }
        });

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 201);
        assert.equal(h.stock.quantity_on_hand, 7);
        assert.equal(h.calls.stockUpdateTransaction, h.transaction);

        assert.equal(h.calls.stockMovements.length, 1);
        assert.equal(h.calls.stockMovements[0].variant_id, 9);
        assert.equal(h.calls.stockMovements[0].quantity, 3);
        assert.equal(h.calls.stockMovements[0].item_id, 4);
    }
);

test(
    'checkout saves the selected variant and server-calculated price to the order item',
    async () => {
        const h = createHarness({
            quantity: 2,
            variantPrice: { id: 91, price: '1200.00' }
        });

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 201);
        assert.equal(h.calls.orderItems.length, 1);
        assert.equal(h.calls.orderItems[0].order_id, 50);
        assert.equal(h.calls.orderItems[0].item_id, 4);
        assert.equal(h.calls.orderItems[0].variant_id, 9);
        assert.equal(h.calls.orderItems[0].quantity, 2);
        assert.equal(h.calls.orderItems[0].unit_price, 1200);
        assert.equal(h.calls.orderItems[0].line_total, 2400);
    }
);

test(
    'checkout rolls back if creating an order item fails',
    async () => {
        const h = createHarness({
            failOrderItemCreate: true
        });

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 500);
        assert.equal(h.transaction.finished, 'rollback');
        assert.equal(h.calls.stockMovements.length, 0);
        assert.equal(h.calls.stockUpdateTransaction, undefined);
    }
);

test(
    'checkout rejects insufficient stock for the selected variant',
    async () => {
        const h = createHarness({
            quantity: 3,
            availableStock: 2
        });

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 409);
        assert.match(
            h.res.body.message,
            /insufficient online stock/i
        );
        assert.equal(h.calls.orderCreated, false);
        assert.equal(h.transaction.finished, 'rollback');
    }
);

test(
    'checkout accepts COD using the existing cash database value',
    async () => {
        const h = createHarness();

        h.req.body.payment_method = 'cod';

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 201);
        assert.equal(h.calls.orderCreated, true);
        assert.equal(h.calls.invoiceAttachmentOrderId, 50);
        assert.equal(
            h.calls.adminEmailDetails.invoiceAttachment.documentStatus,
            'draft'
        );
    }
);

for (const method of ['online', 'card', 'koko', 'mintpay']) {
    test(
        `checkout rejects ${method} until payment integration is enabled`,
        async () => {
            const h = createHarness();

            h.req.body.payment_method = method;

            await h.checkout(h.req, h.res);

            assert.equal(h.res.statusCode, 400);
            assert.equal(h.calls.orderCreated, false);
assert.equal(
    h.transaction.finished,
    undefined
);

            assert.equal(
                h.calls.transactionsStarted,
                0
            );
        }
    );
}

test(
    'checkout safely handles a duplicate idempotency key when no completed order is found',
    async () => {
        const h = createHarness({
            duplicateIdempotencyKey: true,
            existingIdempotencyRecord: null
        });

        await h.checkout(h.req, h.res);

        assert.equal(h.res.statusCode, 409);
        assert.match(
            h.res.body.message,
            /could not be confirmed/i
        );
        assert.equal(h.calls.orderCreated, false);
        assert.equal(h.transaction.finished, 'rollback');
    }
);

test('registered checkout accepts the confirmation key from its qualifying quote', async () => {
    const h = createHarness({ variantPrice: { id: 91, price: '60000.00' } });
    await h.quote(h.req, h.res);
    assert.equal(h.res.statusCode, 200, JSON.stringify(h.res.body));
    const policy = h.res.body.quote.stock_confirmation;
    assert.equal(policy.required, true);
    assert.match(policy.confirmation_key, /^[a-f0-9]{64}$/);

    h.req.body.stock_confirmation = { acknowledged: true, confirmation_key: policy.confirmation_key };
    await h.checkout(h.req, h.res);
    assert.equal(h.res.statusCode, 201, JSON.stringify(h.res.body));
    assert.equal(h.calls.orderItems[0].unit_price, 60000);
});

for (const price of ['0.00', '-1.00', '1.001']) {
    test(`registered quote and order reject invalid explicit COD price ${price}`, async () => {
        for (const action of ['quote', 'checkout']) {
            const h = createHarness({ paymentPrice: { id: 92, price } });
            await h[action](h.req, h.res);
            assert.equal(h.res.statusCode, 409);
            assert.equal(h.transaction.finished, 'rollback');
            assert.equal(h.calls.orderCreated, false);
        }
    });
}

test('registered quote and order agree on COD override and campaign discount', async () => {
    const opts = { paymentPrice: { id: 92, price: '1100.00' }, campaigns: [
        { id: 10, amount: 100, allow_promo_code: false },
        { id: 2, amount: 100, allow_promo_code: true }
    ] };
    const q = createHarness(opts);
    await q.quote(q.req, q.res);
    assert.equal(q.res.statusCode, 200, JSON.stringify(q.res.body));
    const quote = q.res.body.quote;
    assert.equal(quote.items[0].unit_price, 1100);
    assert.equal(quote.items[0].discount_campaign.id, 2);
    assert.equal(quote.items[0].line_total, 2000);
    const h = createHarness(opts);
    await h.checkout(h.req, h.res);
    assert.equal(h.res.statusCode, 201, JSON.stringify(h.res.body));
    assert.equal(h.calls.orderItems[0].unit_price, 1100);
    assert.equal(h.calls.orderItems[0].line_total, 2000);
    assert.equal(h.calls.orderValues.total_amount, quote.total_amount);
});

test('registered quote rejects missing exact selling price even with COD price', async () => {
    const h = createHarness({ variantPrice: null, paymentPrice: { id: 92, price: '1100.00' } });
    await h.quote(h.req, h.res);
    assert.equal(h.res.statusCode, 409);
    assert.deepEqual(h.calls.priceQueries.map(q => q.variant_id), [9]);
    assert.equal(h.transaction.finished, 'rollback');
});

test('registered order rejects a campaign that reduces the unit price to zero', async () => {
    const h = createHarness({ campaigns: [{ id: 1, amount: 1200 }] });
    await h.checkout(h.req, h.res);
    assert.equal(h.res.statusCode, 409);
    assert.equal(h.calls.orderCreated, false);
    assert.equal(h.transaction.finished, 'rollback');
});

test('a changed registered quote or missing signature rolls back before an order or stock mutation',async()=>{
    const initial=createHarness({variantPrice:{id:91,price:1200}});
    await initial.quote(initial.req,initial.res);
    for(const token of [null,initial.res.body.quote.quotation_fingerprint]) {
        const changed=createHarness({variantPrice:{id:91,price:1210}});
        changed.req.body.quotation_fingerprint=token;
        await changed.checkout(changed.req,changed.res);
        assert.equal(changed.res.statusCode,409);
        assert.equal(changed.res.body.code,'QUOTE_RECONFIRMATION_REQUIRED');
        assert.equal(changed.calls.orderCreated,false);
        assert.equal(changed.transaction.finished,'rollback');
    }
});

test('registered card quote prices the selected saved address only when sandbox checkout is authorized', async () => {
    const availability = require('../config/paymentAvailability');
    const sandbox = {
    ...require('./fixtures/localPayableSandbox'),
        NODE_ENV: 'development', DB_HOST: 'localhost', DB_PORT: '3306', DB_NAME: 'south_west',
        PAYABLE_ENABLED: 'true', PAYABLE_APPLICATION_ENABLED: 'true', PAYABLE_SDK_ENABLED: 'true',
        PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true'
    };
    for (const enabled of [false, true]) {
        const env = { ...sandbox, PAYABLE_SANDBOX_CHECKOUT_ENABLED: String(enabled) };
        const h = createHarness({
            method: 'card',
            paymentPrice: { id: 92, price: '1250.00' },
            paymentAvailability: {
                isPaymentMethodEnabled: method => availability.isPaymentMethodEnabled(method, env),
                isPaymentQuoteEnabled: method => availability.isPaymentQuoteEnabled(method, env)
            }
        });
        h.req.body.payment_method = 'card';
        await h.quote(h.req, h.res);
        assert.equal(h.res.statusCode, enabled ? 200 : 400, JSON.stringify(h.res.body));
        if (enabled) {
            assert.equal(h.res.body.quote.address_id, 7);
            assert.equal(h.res.body.quote.items[0].unit_price, 1250);
        } else {
            assert.equal(h.res.body.code, 'CARD_CHECKOUT_UNAVAILABLE');
            await h.checkout(h.req, h.res);
            assert.equal(h.res.statusCode, 400);
            assert.equal(h.res.body.code, 'CARD_CHECKOUT_UNAVAILABLE');
        }
    }
});

test('registered checkout rejects an unlisted saved postcode and prompts correction', async () => {
    const h = createHarness({ postalCode: '99999' });
    await h.quote(h.req, h.res);
    assert.equal(h.res.statusCode, 400);
    assert.match(h.res.body.message, /edit your saved shipping address/i);
    await h.checkout(h.req, h.res);
    assert.equal(h.res.statusCode, 400);
    assert.match(h.res.body.message, /edit your saved shipping address/i);
    assert.equal(h.calls.orderCreated, false);
});

test('registered checkout verifies separate billing even when the shipping address is valid', async () => {
    const h = createHarness();
    h.req.body.billing_same_as_shipping = false;
    h.req.body.billing_address = {
        recipient_name: 'Fixture Customer', phone: '0112345678', address_line_1: 'Fixture Road',
        city: 'Borella', postal_code: '99999', country: 'Sri Lanka'
    };
    await h.checkout(h.req, h.res);
    assert.equal(h.res.statusCode, 400);
    assert.match(h.res.body.message, /billing address.*could not be found/i);
    assert.equal(h.calls.orderCreated, false);

    const valid = createHarness();
    valid.req.body.billing_same_as_shipping = false;
    valid.req.body.billing_address = { ...h.req.body.billing_address, postal_code: '00800' };
    await valid.checkout(valid.req, valid.res);
    assert.equal(valid.res.statusCode, 201);
    assert.equal(valid.calls.orderCreated, true);
});
