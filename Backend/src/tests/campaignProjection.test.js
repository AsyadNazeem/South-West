'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

const now = new Date('2026-12-24T09:00:00Z');
const transaction = {};

const fields = [
    'id',
    'campaign_name',
    'target_type',
    'discount_type',
    'discount_value',
    'allow_promo_code',
    'start_date',
    'end_date'
];

function setup(targetType = 'all_products') {
    const queries = [];
    const categoryQueries = [];

    const service = proxyquire(
        '../services/discountCampaignService',
        {
            '../models': {
                DiscountCampaign: {
                    async findAll(options) {
                        queries.push(options);

                        const campaign = {
                            id: 100,
                            campaign_name: 'Test Campaign',
                            target_type: targetType,
                            discount_type: 'percentage',
                            discount_value: 10,
                            allow_promo_code: true,
                            campaignItems: [{ item_id: 10 }],
                            campaignCategories: [{ category_id: 1 }],
                            campaignBrands: [{ brand_id: 5 }]
                        };

                        if (options.include.some(
                            row => row.as === 'visualFrame'
                        )) {
                            campaign.visual_frame_enabled = true;
                            campaign.visual_priority = 1;
                            campaign.visualFrame = {
                                id: 1,
                                name: 'Sale Frame',
                                is_active: true,
                                image_path: '/sale.png'
                            };
                        }

                        return [campaign];
                    }
                },
                DiscountCampaignItem: {},
                DiscountCampaignCategory: {},
                DiscountCampaignBrand: {},
                CampaignFrame: {},
                Category: {
                    async findAll(options) {
                        categoryQueries.push(options);
                        return [
                            { id: 1, parent_id: null },
                            { id: 2, parent_id: 1 },
                            { id: 3, parent_id: 2 }
                        ];
                    }
                }
            }
        }
    );

    return { service, queries, categoryQueries };
}

test('default campaign retrieval preserves visual frames', async () => {
    const { service, queries } = setup();

    const campaigns = await service.getActiveCampaigns(
        now, transaction
    );

    assert.equal(queries.length, 1);
    assert.equal(queries[0].attributes, undefined);
    assert.equal(queries[0].include.length, 4);
    assert.equal(queries[0].transaction, transaction);
    assert.equal(campaigns[0].visualFrame.id, 1);
});

test('pricing-only retrieval selects eight campaign fields', async () => {
    const { service, queries } = setup();

    await service.getActiveCampaigns(
        now, transaction, { pricingOnly: true }
    );

    assert.deepEqual(queries[0].attributes, fields);
    assert.equal(queries[0].transaction, transaction);
});

test('pricing-only retrieval excludes visual frame join', async () => {
    const { service, queries } = setup();

    const campaigns = await service.getActiveCampaigns(
        now, transaction, { pricingOnly: true }
    );

    assert.deepEqual(
        queries[0].include.map(row => row.as).sort(),
        [
            'campaignBrands',
            'campaignCategories',
            'campaignItems'
        ]
    );

    assert.equal(campaigns[0].visualFrame, undefined);
});

test('pricing-only mode preserves campaign query filters', async () => {
    const { service, queries } = setup();

    await service.getActiveCampaigns(now, transaction);

    await service.getActiveCampaigns(
        now, transaction, { pricingOnly: true }
    );

    assert.deepEqual(queries[0].where, queries[1].where);
    assert.deepEqual(queries[0].order, queries[1].order);
    assert.equal(queries[1].transaction, transaction);
});

test('pricing-only category campaigns retain descendant targets', async () => {
    const { service, categoryQueries } = setup('category');

    const campaigns = await service.getActiveCampaigns(
        now, transaction, { pricingOnly: true }
    );

    assert.deepEqual(
        campaigns[0].campaignCategories
            .map(row => String(row.category_id)).sort(),
        ['1', '2', '3']
    );

    assert.equal(categoryQueries.length, 1);
    assert.equal(categoryQueries[0].transaction, transaction);

    assert.equal(
        service.campaignTargetsItem(
            campaigns[0], { id: 10, category_id: 3 }
        ),
        true
    );
});

test('pricing-only mode preserves discount calculations', async () => {
    const { service } = setup();

    const full = await service.getActiveCampaigns(
        now, transaction
    );

    const light = await service.getActiveCampaigns(
        now, transaction, { pricingOnly: true }
    );

    const expected = service.calculateDiscount(full[0], 10000);
    const actual = service.calculateDiscount(light[0], 10000);

    assert.deepEqual(actual, expected);
    assert.equal(actual.discount_amount, 1000);
    assert.equal(actual.discounted_price, 9000);
});

test('pricing-only all-product campaigns avoid category queries', async () => {
    const { service, categoryQueries } = setup();

    await service.getActiveCampaigns(
        now, transaction, { pricingOnly: true }
    );

    assert.equal(categoryQueries.length, 0);
});

test('pricing-only retrieval does not introduce persistent caching', async () => {
    const { service, queries } = setup();

    await service.getActiveCampaigns(
        now, transaction, { pricingOnly: true }
    );

    await service.getActiveCampaigns(
        new Date(now.getTime() + 1000),
        transaction,
        { pricingOnly: true }
    );

    assert.equal(queries.length, 2);
});
