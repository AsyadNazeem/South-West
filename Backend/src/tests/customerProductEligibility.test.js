'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function loadEligibility({ variants = [], prices = [], payments = [], images = true,
    campaigns = [], itemActive = true } = {}) {
    const calls = {};
    const eligibility = proxyquire('../utils/customerProductEligibility', {
        sequelize: { Op: { in: Symbol('in'), gt: Symbol('gt'), lte: Symbol('lte'), gte: Symbol('gte'), or: Symbol('or'), and: Symbol('and') } },
        '../models': {
            Item: { async findAll() { return [{ id: 12, is_active: itemActive }]; } },
            ItemVariant: { async findAll(options) { calls.variantQuery = options; return variants.map(row => ({item_id:12, is_active:true, ...row})); } },
            ItemPrice: { async findAll(options) { calls.priceQuery = options; return prices.map(row => ({item_id:12, price:'100.00', ...row})); } },
            ItemPaymentPrice: { async findAll(options) { calls.paymentQuery = options; return payments.map(row => ({item_id:12, ...row})); } },
        },
        './productStockHistory': {
            getProductsWithValidImages: async ids => images ? new Set(ids.map(String)) : new Set(),
        },
        '../services/discountCampaignService': {
            getActiveCampaigns: async () => campaigns,
            campaignTargetsItem: () => true,
            calculateDiscount: (campaign, base) => {
                const amount = Math.min(base, campaign.amount);
                return {discount_amount: amount, discounted_price: base - amount};
            },
        },
    });
    return { ...eligibility, calls };
}

test('requires the same variant to have a positive price but not stock history', async () => {
    const eligibility = loadEligibility({
        variants: [{ id: 1 }, { id: 2 }, { id: 3 }],
        prices: [{ variant_id: 1 }, { variant_id: 2 }],
    });
    const result = await eligibility.getEligibleCustomerVariantIds([1, 2, 3]);
    assert.deepEqual([...result], ['1', '2']);
    assert.equal(eligibility.calls.priceQuery.where.price, undefined);
});

test('a product without a valid image is not customer visible', async () => {
    const eligibility = loadEligibility({images:false});
    assert.equal(await eligibility.hasCustomerVisibleProduct(12), false);
    assert.equal(eligibility.calls.variantQuery, undefined);
    assert.equal(eligibility.calls.priceQuery, undefined);
});

test('a never-stocked product with an image and valid variant price is visible', async () => {
    const eligibility = loadEligibility({ variants: [{ id: 4 }], prices: [{ variant_id: 4 }] });
    assert.equal(await eligibility.hasCustomerVisibleProduct(12), true);
});

test('exposes two priced variants while excluding an unpriced third variant', async () => {
    const eligibility = loadEligibility({
        variants: [{ id: 1 }, { id: 2 }, { id: 3 }],
        prices: [{ variant_id: 1 }, { variant_id: 2 }],
    });
    assert.deepEqual([...await eligibility.getEligibleCustomerVariantIds([1, 2, 3])], ['1', '2']);
});

test('out-of-stock products remain eligible when image and variant price exist', async () => {
    const eligibility = loadEligibility({ variants: [{ id: 9 }], prices: [{ variant_id: 9 }] });
    assert.equal(await eligibility.hasCustomerVisibleProduct(12), true);
});

test('customer visibility requires exact current LKR records, selected before validating amounts', async () => {
    const eligibility = loadEligibility({ variants: [{ id: 7 }], prices: [{ variant_id: 7 }] });
    await eligibility.getEligibleCustomerVariantIds([7]);
    const where = eligibility.calls.priceQuery.where;
    assert.equal(where.price, undefined);
    assert.equal(where.price_type, 'selling');
    assert.equal(where.currency, 'LKR');
    assert.equal(where.is_active, true);
    assert.ok(where[Object.getOwnPropertySymbols(where).find(symbol => symbol.description === 'and')]);
    assert.deepEqual(eligibility.calls.priceQuery.order, [['effective_from', 'DESC'], ['id', 'DESC']]);
    assert.deepEqual(eligibility.calls.paymentQuery.order, [['id', 'DESC']]);
    assert.equal(eligibility.calls.paymentQuery.where.payment_method, 'cash');
    assert.equal(eligibility.calls.paymentQuery.where.currency, 'LKR');
});

test('newest invalid selling or COD record never falls back to older valid or parent records', async () => {
    const variants = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
    const eligibility = loadEligibility({ variants, prices: [
        { variant_id: 1, price: '0.00' }, { variant_id: 1 },
        { variant_id: 2 }, { variant_id: 3 }, { variant_id: null },
    ], payments: [
        { variant_id: 2, price: '0.00' }, { variant_id: 2, price: '100.00' },
    ] });
    assert.deepEqual([...await eligibility.getEligibleCustomerVariantIds([1, 2, 3, 4])], ['3']);
});

test('campaigns are applied independently per valid COD offer', async () => {
    const eligibility = loadEligibility({ variants: [{ id: 1 }, { id: 2 }], prices: [
        { variant_id: 1 }, { variant_id: 2 },
    ], payments: [{ variant_id: 2, price: '150.00' }], campaigns: [{id:1, amount:100}] });
    assert.deepEqual([...await eligibility.getEligibleCustomerVariantIds([1, 2])], ['2']);
});

test('inactive item or foreign variant cannot become customer visible', async () => {
    const fixture = { variants: [{ id: 1 }], prices: [{ variant_id: 1 }] };
    assert.equal(await loadEligibility({...fixture, itemActive:false}).hasCustomerVisibleProduct(12), false);
    const foreign = loadEligibility({...fixture, variants: [{id:1, item_id:99}]});
    assert.equal((await foreign.getEligibleCustomerVariantIds([1])).size, 0);
});
