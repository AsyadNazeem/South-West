'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveCatalogOffers } = require('../services/customerPricingService');

const Op = Object.fromEntries(
    ['in', 'and', 'or', 'lte', 'gte'].map(k => [k, Symbol(k)])
);

const now = new Date('2026-12-24T09:00:00Z');
const transaction = {};
const items = [{ id: '1', is_active: true }];
const variants = [{
    id: '9007199254740993',
    item_id: '1',
    is_active: true
}];

function row(id, price) {
    return {
        id,
        item_id: items[0].id,
        variant_id: variants[0].id,
        price
    };
}

function setup({
    selling = [row('10', '1000.00')],
    payments = [],
    campaigns = []
} = {}) {
    const calls = [];

    const deps = {
        Op,
        methodEnabled: method => method === 'cash',
        ItemPrice: {
            async findAll(options) {
                calls.push(['selling', options]);
                return selling;
            }
        },
        ItemPaymentPrice: {
            async findAll(options) {
                calls.push(['payment', options]);
                return payments;
            }
        },
        async getActiveCampaigns(time, tx) {
            calls.push(['campaigns', time, tx]);
            return campaigns;
        },
        campaignTargetsItem: () => true,
        calculateDiscount: (campaign, base) => {
            const amount = Math.min(base, campaign.amount);
            return {
                discount_amount: amount,
                discounted_price: base - amount
            };
        }
    };

    return {
        calls,
        resolve: options => resolveCatalogOffers(deps, {
            items, variants, now, transaction, ...options
        })
    };
}

test('bulk pricing selects only required columns and raw rows', async () => {
    const { resolve, calls } = setup();
    const offers = await resolve();

    assert.equal(offers.size, 1);

    for (const [, query] of calls.slice(0, 2)) {
        assert.deepEqual(query.attributes, [
            'id', 'item_id', 'variant_id', 'price'
        ]);
        assert.equal(query.raw, true);
        assert.equal(query.transaction, transaction);
        assert.equal(query.where.currency, 'LKR');
        assert.equal(query.where.is_active, true);
        assert.deepEqual(query.where.item_id[Op.in], ['1']);
        assert.deepEqual(
            query.where.variant_id[Op.in],
            [variants[0].id]
        );
    }

    const selling = calls[0][1];
    const payment = calls[1][1];

    assert.equal(selling.where.price_type, 'selling');
    assert.deepEqual(selling.order, [
        ['effective_from', 'DESC'], ['id', 'DESC']
    ]);

    assert.deepEqual(selling.where[Op.and], [
        { [Op.or]: [
            { effective_from: null },
            { effective_from: { [Op.lte]: now } }
        ] },
        { [Op.or]: [
            { effective_to: null },
            { effective_to: { [Op.gte]: now } }
        ] }
    ]);

    assert.equal(payment.where.payment_method, 'cash');
    assert.deepEqual(payment.order, [['id', 'DESC']]);
    assert.deepEqual(calls[2], ['campaigns', now, transaction]);
});

test('bulk pricing preserves latest ordered selling record', async () => {
    const { resolve } = setup({
        selling: [
            row('20', '1200.00'),
            row('10', '800.00')
        ]
    });

    const offers = await resolve();
    const offer = offers.get(variants[0].id);

    assert.equal(offer.selling_price_id, '20');
    assert.equal(offer.final_price, 1200);
});

test('bulk pricing never falls back to older valid selling rows', async () => {
    const { resolve } = setup({
        selling: [
            row('20', '0.00'),
            row('10', '800.00')
        ]
    });

    assert.equal((await resolve()).size, 0);
});

test('bulk pricing never falls back from an invalid latest COD row', async () => {
    const { resolve } = setup({
        payments: [
            row('30', '0.00'),
            row('20', '900.00')
        ]
    });

    assert.equal((await resolve()).size, 0);
});

test('bulk pricing preserves COD and campaign calculations', async () => {
    const { resolve, calls } = setup({
        payments: [row('30', '900.00')]
    });

    const offers = await resolve({
        campaigns: [{ id: '1', amount: 100 }]
    });

    const offer = offers.get(variants[0].id);

    assert.equal(offer.payment_price_id, '30');
    assert.equal(offer.original_price, 900);
    assert.equal(offer.final_price, 800);
    assert.equal(offer.campaign.campaign_id, '1');
    assert.equal(calls.length, 2);
});

test('empty bulk pricing scope performs no queries', async () => {
    const { resolve, calls } = setup();

    assert.equal((await resolve({ items: [] })).size, 0);
    assert.equal((await resolve({ variants: [] })).size, 0);
    assert.equal(calls.length, 0);
});
