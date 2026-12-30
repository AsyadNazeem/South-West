'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function setup(targets = [1], overrides = {}) {
    let categoryQueries = 0;

    const campaign = {
        id: 100,
        campaign_name: 'Category Discount',
        target_type: 'category',
        discount_type: 'percentage',
        discount_value: 10,
        campaignCategories: targets.map(category_id => ({
            category_id
        })),
        visual_frame_enabled: true,
        visual_priority: 1,
        visualFrame: {
            id: 1,
            name: 'Sale Frame',
            is_active: true,
            image_path: '/sale.png'
        },
        ...overrides
    };

    const service = proxyquire(
        '../services/discountCampaignService',
        {
            '../models': {
                DiscountCampaign: {
                    findAll: async () => [
                        {
                            ...campaign,
                            campaignCategories:
                                campaign.campaignCategories.map(
                                    row => ({ ...row })
                                )
                        }
                    ]
                },
                DiscountCampaignItem: {},
                DiscountCampaignCategory: {},
                DiscountCampaignBrand: {},
                CampaignFrame: {},
                Category: {
                    findAll: async () => {
                        categoryQueries++;

                        return [
                            { id: 1, parent_id: null },
                            { id: 2, parent_id: 1 },
                            { id: 3, parent_id: 2 },
                            { id: 4, parent_id: null }
                        ];
                    }
                }
            }
        }
    );

    return {
        service,
        categoryQueries: () => categoryQueries
    };
}

test('Parent campaign discounts direct products', async () => {
    const { service } = setup();

    const result = await service.getBestDiscountForItem(
        { id: 10, category_id: 1 },
        10000
    );

    assert.equal(result.discounted_price, 9000);
});

test('Parent campaign discounts subcategory products', async () => {
    const { service } = setup();

    const result = await service.getBestDiscountForItem(
        { id: 10, category_id: 2 },
        10000
    );

    assert.equal(result.discount_amount, 1000);
    assert.equal(result.discounted_price, 9000);
});

test('Deeply nested products receive discounts', async () => {
    const { service } = setup();

    const result = await service.getBestDiscountForItem(
        { id: 10, category_id: 3 },
        10000
    );

    assert.equal(result.discounted_price, 9000);
});

test('Unrelated categories receive no discount', async () => {
    const { service } = setup();

    const result = await service.getBestDiscountForItem(
        { id: 10, category_id: 4 },
        10000
    );

    assert.equal(result, null);
});

test('Subcategory campaign excludes its parent', async () => {
    const { service } = setup([2]);

    const result = await service.getBestDiscountForItem(
        { id: 10, category_id: 1 },
        10000
    );

    assert.equal(result, null);
});

test('Overlapping category targets do not double discounts', async () => {
    const { service } = setup([1, 2, 3]);

    const result = await service.getBestDiscountForItem(
        { id: 10, category_id: 3 },
        10000
    );

    assert.equal(result.discount_amount, 1000);
    assert.equal(result.discounted_price, 9000);
});

test('Campaign visuals include descendant products', async () => {
    const { service } = setup();
    const campaigns = await service.getActiveCampaigns();

    const visual = service.getBestVisualCampaignForItem(
        { id: 10, category_id: 3 },
        campaigns
    );

    assert.equal(visual.campaign_id, 100);
    assert.equal(visual.frame_id, 1);
});

test('Expanded targets are available to SQL consumers', async () => {
    const { service } = setup();
    const campaigns = await service.getActiveCampaigns();

    const ids = campaigns[0].campaignCategories
        .map(row => String(row.category_id))
        .sort();

    assert.deepEqual(ids, ['1', '2', '3']);
});

test('Category hierarchy is loaded once per campaign load', async () => {
    const { service, categoryQueries } = setup();

    await service.getActiveCampaigns();

    assert.equal(categoryQueries(), 1);
});

test('All-product campaigns need no category query', async () => {
    const { service, categoryQueries } = setup([], {
        target_type: 'all_products'
    });

    const result = await service.getBestDiscountForItem(
        { id: 10, category_id: 4 },
        10000
    );

    assert.equal(result.discounted_price, 9000);
    assert.equal(categoryQueries(), 0);
});

test('Fixed amount discounts work for descendants', async () => {
    const { service } = setup([1], {
        discount_type: 'fixed_amount',
        discount_value: 1500
    });

    const result = await service.getBestDiscountForItem(
        { id: 10, category_id: 3 },
        10000
    );

    assert.equal(result.discounted_price, 8500);
});
