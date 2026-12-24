'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

const now = new Date('2026-12-24T09:00:00Z');
const transaction = {};

const Op = Object.fromEntries(
    ['in', 'and', 'or', 'lte', 'gte'].map(k => [k, Symbol(k)])
);

function setup({
    images = true,
    variants = [{ id: '7', item_id: '12', is_active: true }],
    items = [{ id: '12', is_active: true }],
    prices = [{
        id: '1',
        item_id: '12',
        variant_id: '7',
        price: '1000.00'
    }]
} = {}) {
    const calls = [];

    const eligibility = proxyquire(
        '../utils/customerProductEligibility',
        {
            sequelize: { Op },
            '../models': {
                Item: {
                    async findAll(options) {
                        calls.push(['items', options]);
                        return items;
                    }
                },
                ItemVariant: {
                    async findAll(options) {
                        calls.push(['variants', options]);
                        return variants;
                    }
                },
                ItemPrice: {
                    async findAll(options) {
                        calls.push(['selling', options]);
                        return prices;
                    }
                },
                ItemPaymentPrice: {
                    async findAll(options) {
                        calls.push(['payment', options]);
                        return [];
                    }
                }
            },
            './productStockHistory': {
                async getProductsWithValidImages(ids, tx) {
                    calls.push(['images', ids, tx]);
                    return images
                        ? new Set(ids.map(String))
                        : new Set();
                }
            },
            '../services/discountCampaignService': {
                async getActiveCampaigns(time, tx) {
                    calls.push(['campaigns', time, tx]);
                    return [];
                },
                campaignTargetsItem: () => true,
                calculateDiscount: () => {
                    throw new Error('Unexpected campaign');
                }
            }
        }
    );

    return {
        eligibility,
        calls,
        count: name => calls.filter(row => row[0] === name).length
    };
}

test('product eligibility retrieves variants exactly once', async () => {
    const { eligibility, calls, count } = setup();

    assert.equal(
        await eligibility.hasCustomerVisibleProduct('12', now, transaction),
        true
    );

    assert.equal(count('variants'), 1);
    assert.equal(count('items'), 1);
    assert.equal(count('selling'), 1);
    assert.equal(count('payment'), 1);
    assert.equal(count('campaigns'), 1);

    const query = calls.find(row => row[0] === 'variants')[1];

    assert.deepEqual(query.attributes, [
        'id', 'item_id', 'is_active'
    ]);

    assert.equal(query.where.item_id, '12');
    assert.equal(query.where.is_active, true);
    assert.equal(query.raw, true);
});

test('eligibility preserves transaction propagation', async () => {
    const { eligibility, calls } = setup();

    await eligibility.hasCustomerVisibleProduct(
        '12', now, transaction
    );

    for (const [name, options, tx] of calls) {
        if (name === 'images' || name === 'campaigns') {
            assert.equal(tx, transaction);
        } else {
            assert.equal(options.transaction, transaction);
        }
    }

    assert.deepEqual(
        calls.find(row => row[0] === 'campaigns'),
        ['campaigns', now, transaction]
    );
});

test('missing images prevent all subsequent eligibility queries', async () => {
    const { eligibility, calls } = setup({ images: false });

    assert.equal(
        await eligibility.hasCustomerVisibleProduct('12'),
        false
    );

    assert.deepEqual(calls.map(row => row[0]), ['images']);
});

test('empty variant results prevent item and price queries', async () => {
    const { eligibility, calls } = setup({ variants: [] });

    assert.equal(
        await eligibility.hasCustomerVisibleProduct('12'),
        false
    );

    assert.deepEqual(
        calls.map(row => row[0]),
        ['images', 'variants']
    );
});

test('foreign variants cannot make a product visible', async () => {
    const { eligibility, calls } = setup({
        variants: [{
            id: '7',
            item_id: '99',
            is_active: true
        }]
    });

    assert.equal(
        await eligibility.hasCustomerVisibleProduct('12'),
        false
    );

    assert.deepEqual(
        calls.map(row => row[0]),
        ['images', 'variants']
    );
});

test('inactive variants cannot make a product visible', async () => {
    const { eligibility, count } = setup({
        variants: [{
            id: '7',
            item_id: '12',
            is_active: false
        }]
    });

    assert.equal(
        await eligibility.hasCustomerVisibleProduct('12'),
        false
    );

    assert.equal(count('variants'), 1);
});

test('inactive products cannot become customer visible', async () => {
    const { eligibility, count } = setup({
        items: [{ id: '12', is_active: false }]
    });

    assert.equal(
        await eligibility.hasCustomerVisibleProduct('12'),
        false
    );

    assert.equal(count('variants'), 1);
});

test('public variant eligibility retains deduplicated ID scope', async () => {
    const { eligibility, calls, count } = setup();

    const result = await eligibility.getEligibleCustomerVariantIds(
        ['7', 7, null], now, transaction
    );

    assert.deepEqual([...result], ['7']);
    assert.equal(count('variants'), 1);

    const query = calls.find(row => row[0] === 'variants')[1];

    assert.deepEqual(query.where.id[Op.in], ['7']);
    assert.equal(query.where.is_active, true);
});

test('empty public variant scope performs no queries', async () => {
    const { eligibility, calls } = setup();

    assert.equal(
        (await eligibility.getEligibleCustomerVariantIds([])).size,
        0
    );

    assert.equal(calls.length, 0);
});

test('eligibility records are not cached across requests', async () => {
    const { eligibility, count } = setup();

    await eligibility.hasCustomerVisibleProduct('12');
    await eligibility.hasCustomerVisibleProduct('12');

    assert.equal(count('variants'), 2);
    assert.equal(count('selling'), 2);
    assert.equal(count('images'), 2);
});
