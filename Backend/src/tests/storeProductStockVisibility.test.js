'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function response() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

function loadController(withSecondVariant = false, visibleAfterSelection = true, pricing = {}, videoOptions = {}) {
    const variant = {
        id: 15,
        item_id: 9,
        variant_sku: 'TEST-001',
        variant_name: 'Standard',
        attributes: {},
        is_default: true,
        is_active: true,
    };

const item = {
    id: 9,
    item_name: 'Never Stocked Product',
    is_active: true,
    category_id: 2,
    item_type_id: 3,
    images: [{
        id: 1,
        file_path: 'items/images/test-product.jpg',
        url: 'items/images/test-product.jpg',
        is_primary: true,
        sort_order: 0,
    }],
};

    const variants = withSecondVariant ? [variant, { ...variant, id: 16, is_default: false }] : [variant];
    return proxyquire('../controllers/storeProductController', {
        '../models': {
Item: {
    async findAll() {
        return [{
            ...item,
            toJSON() {
                return { ...item };
            },
        }];
    },
    async findOne() { return item; },
},
            Brand: {}, Category: {}, Warranty: {},
            ItemVariant: {
                async findAll() { return variants; },
                async findByPk() { return { id: 15, colors: [] }; },
            },
ItemPrice: {
    async findOne({ where, order }) {
        assert.equal(where.item_id, 9);
        assert.ok([15, 16].includes(where.variant_id));
        assert.equal(where.currency, 'LKR');
        assert.equal(where.is_active, true);
        assert.deepEqual(order, [['effective_from', 'DESC'], ['id', 'DESC']]);
        return pricing.missingSelling ? null : { id: 1, price: 1000, currency: 'LKR' };
    },
    async findAll() {
        return pricing.missingSelling ? [] : variants.map(v => ({
            id: v.id, item_id: 9, variant_id: v.id, price: 1000, currency: 'LKR',
            effective_from: new Date('2026-01-01'), effective_to: null,
        }));
    },
},
            ItemPaymentPrice: {
                async findAll({ where, order }) {
                    assert.equal(where.currency, 'LKR');
                    assert.equal(where.payment_method, 'cash');
                    assert.deepEqual(order, [['id', 'DESC']]);
                    if (pricing.queryError) throw new Error('Simulated database failure');
                    return variants.flatMap(v => {
                        const price = pricing.byVariant?.[v.id] ?? pricing.cash;
                        return price === undefined ? [] : [{ id: v.id, item_id: 9, variant_id: v.id, price }];
                    });
                },
                async findOne({ where, order }) {
                    assert.equal(where.item_id, 9);
                    assert.ok([15, 16].includes(where.variant_id));
                    assert.equal(where.currency, 'LKR');
                    assert.equal(where.is_active, true);
                    assert.equal(where.payment_method, 'cash');
                    assert.deepEqual(order, [['id', 'DESC']]);
                    if (pricing.queryError) throw new Error('Simulated database failure');
                    const price = pricing.byVariant?.[where.variant_id] ?? pricing.cash;
                    return price === undefined ? null : { id: 2, price };
                },
            },
            ItemImage: {},
            ItemVideo: {
                async findOne(options) {
                    videoOptions.calls = (videoOptions.calls || 0) + 1;
                    videoOptions.lastQuery = options;
                    return videoOptions.video || null;
                },
            },
            ItemSpecificationValue: {},
            ItemSpecification: {},
            ItemTypeSpecification: {
                async findAll(query) {
                    assert.equal(query.where.item_type_id, item.item_type_id);
                    assert.deepEqual(query.include[0].where, { is_active: true, data_type: 'select' });
                    return [{ specification: { name: 'Interface', options: [] } },
                        { specification: { name: 'Connector Type', options: ['USB', '3.5MM'] } }];
                }
            },
            InventoryStock: {
                async findAll() { return []; },
            },
            InventoryLocation: {},
ProductReview: {
    async findAll() {
        return [];
    },
},
            ItemColor: {},
            sequelize: {},
        },
        '../utils/storeProductListingQuery': {
            getEligibleProductPage: async () => [
                { id: 9, shuffle_score: 123, catalog_total: 21 },
            ],
            getEligibleBrandIds: async () => [],
        },
        '../utils/productStockHistory': {
            getProductsWithStockEvidence: async () => new Set(),
            getAllProductsWithValidImages: async () => new Set(['9']),
            getProductsWithValidImages: async () => new Set(visibleAfterSelection ? ['9'] : []),
        },
        '../utils/customerProductEligibility': {
            hasCustomerVisibleProduct: async () => true,
            getEligibleCustomerVariantIds: async () => new Set(variants.map(v => String(v.id))),
        },
'../services/discountCampaignService': {
    getActiveCampaigns: async () => pricing.campaigns || [],
    campaignTargetsItem: () => true,
    calculateDiscount: (campaign, base) => {
        const discount_amount = Math.min(base, campaign.amount);
        return { discount_amount, discounted_price: base - discount_amount,
            discount_percentage: discount_amount / base * 100 };
    },
    getBestVisualCampaignForItem: async () => null,
},
        '../utils/fileStorage': {
            getResponsiveImageMetadata: async () => [],
            buildFileUrl: value => value,
            isValidUploadedImagePath: async () => true,
        },
    });
}

test('public product listings include never-stocked products when otherwise eligible', async () => {
    const controller = loadController();
    const res = response();

    await controller.getStoreProducts({ query: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].id, 9);
});

test('direct customer variant endpoint exposes eligible never-stocked products as out of stock', async () => {
    const controller = loadController();
    const res = response();

    await controller.getStoreProductVariants({ params: { id: '9' } }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].id, 15);
    assert.equal(res.body.data[0].available_quantity, 0);
    assert.equal(res.body.data[0].in_stock, false);
});


test('public variant response retains SKU rows and adds only ordered Select names with saved options', async () => {
    const res = response();
    await loadController(true).getStoreProductVariants({ params: { id: '9' } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data.map(v => v.id), [15, 16]);
    assert.deepEqual(res.body.preferred_attributes, ['Connector Type']);
});

test('numbered catalog requests reject ambiguous pages and preserve the public product formatter', async () => {
    const controller = loadController();
    for (const catalogPage of ['0','-1','1.2','x','01','5001','999999999999',['1','2']]) {
        const res = response();
        await controller.getStoreProducts({query:{paginate:'1',limit:'20',catalogPage}},res);
        assert.equal(res.statusCode,400,String(catalogPage));
    }
    for (const extra of [{sort:'price_asc'}, {offers:'1'}, {brandIds:'2'}, {categoryIds:'3'},
        {cursor:''}, {seed:'fixed'}, {limit:'20x'}, {limit:['20']}, {unknown:'1'}]) {
        const res = response();
        await controller.getStoreProducts({query:{paginate:'1',limit:'20',catalogPage:'1',...extra}},res);
        assert.equal(res.statusCode,400);
    }
    const res = response();
    await controller.getStoreProducts({query:{paginate:'1',limit:'20',catalogPage:'2'}},res);
    assert.equal(res.statusCode,200);
    assert.equal(res.body.data[0].id,9);
    assert.equal(res.body.pagination.nextCursor,null);
    assert.equal(res.body.pagination.totalPages,2);
});

test('a numbered page cannot report a false terminal page after eligibility changes', async () => {
    const res = response();
    await loadController(false, false).getStoreProducts({query:{paginate:'1', catalogPage:'2'}}, res);
    assert.equal(res.statusCode,503);
    assert.equal(res.body.success,false);
});


test('variant API advertises final COD price and deterministic campaign, not disabled providers', async () => {
    const res = response();
    await loadController(false, true, { cash: '900.00', campaigns: [
        { id: 10, amount: 100 }, { id: 2, amount: 100 }
    ] }).getStoreProductVariants({ params: { id: '9' } }, res);
    assert.equal(res.statusCode, 200);
    const row = res.body.data[0];
    assert.equal(row.original_price, 900);
    assert.equal(row.selling_price, 800);
    assert.equal(row.discount_amount, 100);
    assert.equal(row.discount_campaign.id, 2);
    assert.deepEqual(row.payment_prices, { cash: 800 });
});

test('variant API falls back to exact selling price only when COD price is absent', async () => {
    const res = response();
    await loadController().getStoreProductVariants({ params: { id: '9' } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data[0].payment_prices, { cash: 1000 });
    assert.equal(res.body.data[0].selling_price, 1000);
});

test('variant API omits invalid offers while retaining eligible sibling variants', async () => {
    const res = response();
    await loadController(true, true, { byVariant: { 15: '0.00', 16: '950.00' } })
        .getStoreProductVariants({ params: { id: '9' } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data.map(row => [row.id, row.selling_price]), [[16, 950]]);
});

test('variant API fails closed for missing or invalid prices and full discounts', async () => {
    for (const pricing of [{ cash: '0.00' }, { cash: '-1.00' }, { cash: '1.001' },
        { missingSelling: true, cash: 900 }, { campaigns: [{ id: 1, amount: 1000 }] }]) {
        const res = response();
        await loadController(false, true, pricing).getStoreProductVariants({ params: { id: '9' } }, res);
        assert.equal(res.statusCode, 404, JSON.stringify(res.body));
        assert.equal(res.body.data, undefined);
    }
});

test('variant API returns server failure for unexpected price query errors', async () => {
    const res = response();
    await loadController(false, true, { queryError: true }).getStoreProductVariants({ params: { id: '9' } }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.data, undefined);
});


test('bulk listing chooses the lowest valid discounted COD offer, not an invalid cheaper SKU', async () => {
    const res = response();
    await loadController(true, true, { byVariant: { 15: '0.00', 16: '950.00' },
        campaigns: [{ id: 10, amount: 50 }, { id: 2, amount: 50 }] }).getStoreProducts({ query: {} }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.data[0].price, 900);
    assert.equal(res.body.data[0].original_price, 950);
    assert.equal(res.body.data[0].discount_campaign.id, 2);
});

test('bulk listing excludes all invalid offers and rejects unexpected query failures', async () => {
    for (const pricing of [{ cash: '0.00' }, { missingSelling: true }, { campaigns: [{ id: 1, amount: 1000 }] }]) {
        const res = response();
        await loadController(false, true, pricing).getStoreProducts({ query: {} }, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.data, []);
    }
    const res = response();
    await loadController(false, true, { queryError: true }).getStoreProducts({ query: {} }, res);
    assert.equal(res.statusCode, 500);
});


test('product detail response includes its active product video', async () => {
    const videoOptions = {
        video: {
            url: 'https://cdn.example.test/items/videos/test-video.webm',
            mime_type: 'video/webm',
        },
    };
    const controller = loadController(false, true, {}, videoOptions);
    const res = response();

    await controller.getStoreProducts({
        query: { publicId: 'test-public-id' },
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.length, 1);
    assert.deepEqual(res.body.data[0].video, {
        url: videoOptions.video.url,
        mime_type: 'video/webm',
    });
    assert.equal(videoOptions.calls, 1);
    assert.deepEqual(videoOptions.lastQuery.where, {
        item_id: 9,
        is_active: true,
    });
    assert.deepEqual(videoOptions.lastQuery.attributes, [
        'id', 'file_path', 'storage_driver', 'mime_type',
    ]);
});

test('normal product listings do not query or include product videos', async () => {
    const videoOptions = {};
    const controller = loadController(false, true, {}, videoOptions);
    const res = response();

    await controller.getStoreProducts({ query: {} }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(videoOptions.calls || 0, 0);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].video, undefined);
});
