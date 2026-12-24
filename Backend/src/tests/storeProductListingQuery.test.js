'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    getEligibleProductPage,
    getEligibleBrandIds,
} = require('../utils/storeProductListingQuery');

const SEED = 'abcdef0123456789abcdef0123456789';

test('queries only eligible active products with valid selling prices', async () => {
    let captured;

    const sequelize = {
        async query(sql, options) {
            captured = { sql, options };
            return [];
        },
    };

    await getEligibleProductPage({
        sequelize,
        seed: SEED,
        limit: 20,
        imageItemIds: ['3', '4'],
    });

    assert.match(captured.sql, /items\.is_active = 1/);
    assert.match(captured.sql, /items\.id IN \(:imageItemIds\)/);
    assert.doesNotMatch(captured.sql, /inventory_stock_movements|inventory_stock/);
    assert.match(captured.sql, /item_variants/);
    assert.match(captured.sql, /eligible_price\.price_type = 'selling'/);
    assert.match(captured.sql, /eligible_price\.currency = 'LKR'/);
    assert.match(captured.sql, /eligible_price\.is_active = 1/);
    assert.match(captured.sql, /eligible_price\.price > 0/);
    assert.match(captured.sql, /eligible_price\.effective_from <= FROM_UNIXTIME\(:pricingEpoch\)/);
    assert.match(captured.sql, /eligible_price\.effective_to >= FROM_UNIXTIME\(:pricingEpoch\)/);
    assert.deepEqual(captured.options.replacements.imageItemIds, ['3', '4']);
    assert.equal(captured.options.replacements.limit, 21);
});

test('uses deterministic shuffle ordering and cursor continuation', async () => {
    let captured;

    const sequelize = {
        async query(sql, options) {
            captured = { sql, options };
            return [];
        },
    };

    await getEligibleProductPage({
        sequelize,
        seed: SEED,
        limit: 25,
        cursor: {
            score: 123456,
            id: '987654321012345678',
        },
    });

    assert.match(captured.sql, /CRC32\(CONCAT/);
    assert.match(captured.sql, /ORDER BY shuffle_score ASC, items\.id ASC/);
    assert.match(captured.sql, /CRC32\(CONCAT\([\s\S]*?\)\) > :cursorScore/);
    assert.match(captured.sql, /items\.id > :cursorId/);
    assert.equal(captured.options.replacements.cursorScore, 123456);
    assert.equal(captured.options.replacements.cursorId, '987654321012345678');
    assert.equal(captured.options.replacements.limit, 26);
});

test('does not add cursor conditions to the first page', async () => {
    let captured;

    const sequelize = {
        async query(sql, options) {
            captured = { sql, options };
            return [];
        },
    };

    await getEligibleProductPage({
        sequelize,
        seed: SEED,
        limit: 20,
    });

    assert.doesNotMatch(captured.sql, /cursorScore/);
    assert.doesNotMatch(captured.sql, /cursorId/);
});

test('rejects invalid shuffle seeds before querying', async () => {
    let queried = false;

    const sequelize = {
        async query() {
            queried = true;
            return [];
        },
    };

    await assert.rejects(
        getEligibleProductPage({
            sequelize,
            seed: 'invalid',
            limit: 20,
        })
    );

    assert.equal(queried, false);
});

test('returns no customer products when there are no valid uploaded image ids', async () => {
    let queries = 0;

    const rows = await getEligibleProductPage({
        sequelize: {
            async query() {
                queries++;
                return [];
            }
        },
        seed: SEED,
        limit: 20,
        imageItemIds: [],
    });

    assert.deepEqual(rows, []);
    assert.equal(queries, 0);
});

test('top-rated listing ranks eligible items by approved rating and review count with a bounded page', async () => {
    let captured;
    const rankedRows = [
        { id: 8, rating: 5, review_count: 4 },
        { id: 3, rating: 5, review_count: 2 },
        { id: 12, rating: 4, review_count: 1 },
    ];
    const sequelize = {
        async query(sql, options) {
            captured = { sql, options };
            return rankedRows;
        },
    };

    const rows = await getEligibleProductPage({
        sequelize,
        seed: SEED,
        limit: 12,
        sort: 'top_rated',
        filters: { minRating: 4 },
    });

    assert.deepEqual(rows, rankedRows);
    assert.match(captured.sql, /INNER JOIN \([\s\S]*AVG\(rating\)[\s\S]*COUNT\(\*\)[\s\S]*FROM product_reviews[\s\S]*WHERE status = 'approved'/);
    assert.match(captured.sql, /approved_review_summary\.rating >= :minRating/);
    assert.match(captured.sql, /ORDER BY approved_review_summary\.rating DESC, approved_review_summary\.review_count DESC, items\.id ASC/);
    assert.doesNotMatch(captured.sql, /LEFT JOIN \(\s*SELECT item_id, AVG/);
    assert.equal(captured.options.replacements.minRating, 4);
    assert.equal(captured.options.replacements.limit, 13);
    assert.equal(rows.some(row => row.rating == null), false);
});

test('eligible brand ids use the same active-product and current selling-price rules as the storefront listing', async () => {
    let captured;
    const sequelize = {
        async query(sql, options) {
            captured = { sql, options };
            return [{ brand_id: 4 }, { brand_id: 9 }];
        },
    };

    const ids = await getEligibleBrandIds({ sequelize, now: new Date('2026-11-07T00:00:00Z'), imageItemIds: ['3', '4'], campaigns: [] });

    assert.deepEqual(ids, [4, 9]);
    assert.match(captured.sql, /SELECT DISTINCT items\.brand_id/);
    assert.match(captured.sql, /items\.is_active = 1/);
    assert.match(captured.sql, /items\.brand_id IS NOT NULL/);
    assert.doesNotMatch(captured.sql, /inventory_stock_movements|inventory_stock/);
    assert.match(captured.sql, /items\.id IN \(:imageItemIds\)/);
    assert.match(captured.sql, /eligible_variant\.is_active = 1/);
    assert.match(captured.sql, /eligible_price\.price_type = 'selling'/);
    assert.match(captured.sql, /eligible_price\.currency = 'LKR'/);
    assert.match(captured.sql, /eligible_price\.is_active = 1/);
    assert.match(captured.sql, /eligible_price\.price > 0/);
    assert.match(captured.sql, /eligible_price\.effective_from <= FROM_UNIXTIME\(:pricingEpoch\)/);
    assert.match(captured.sql, /eligible_price\.effective_to >= FROM_UNIXTIME\(:pricingEpoch\)/);
    assert.equal(new Date(captured.options.replacements.pricingEpoch * 1000).toISOString(), '2026-11-07T00:00:00.000Z');
});

test('numbered Shop pages use deterministic ordering and a bound offset', async () => {
    let result;
    await getEligibleProductPage({ sequelize:{query:async(sql, options)=>{result={sql,options};return []}},
        seed:SEED, limit:20, catalogOffset:40, imageItemIds:[1] });
    assert.match(result.sql,/ORDER BY items.public_id ASC, items.id ASC/);
    assert.match(result.sql,/COUNT\(\*\) OVER \(\) AS catalog_total/);
    assert.match(result.sql,/OFFSET :catalogOffset/);
    assert.equal(result.options.replacements.catalogOffset,40);
    assert.equal(result.options.replacements.limit,21);
});


test('SQL chooses latest selling and cash records before validating price and discounts each eligible SKU', async () => {
    let captured;
    await getEligibleProductPage({ sequelize: { async query(sql, options) { captured = { sql, options }; return []; } },
        seed: SEED, limit: 20, sort: 'price_asc', filters: { minPrice: 50, maxPrice: 1000, inStock: true },
        campaigns: [{ id: 1, target_type: 'all_products', discount_type: 'percentage', discount_value: 10 }] });
    const { sql, options } = captured;
    assert.match(sql, /ORDER BY candidate\.effective_from DESC, candidate\.id DESC LIMIT 1/);
    assert.doesNotMatch(sql, /candidate\.price > 0/);
    assert.match(sql, /payment\.payment_method = 'cash'/);
    assert.match(sql, /ORDER BY payment\.id DESC LIMIT 1/);
    assert.match(sql, /COALESCE\(cash_price\.price, eligible_price\.price\)/);
    assert.match(sql, /MIN\(ROUND/);
    assert.match(sql, /AS catalog_price/);
    assert.match(sql, /stock\.variant_id = eligible_variant\.id/);
    assert.equal(options.replacements.campaign_0_value, 10);
    assert.equal(options.replacements.minPrice, 50);
    assert.equal(options.replacements.maxPrice, 1000);
});


test('empty image scope still rejects invalid shuffle seeds', async () => {
    await assert.rejects(getEligibleProductPage({
        sequelize: {
            async query() {
                assert.fail('Unexpected listing query');
            }
        },
        seed: 'invalid',
        limit: 20,
        imageItemIds: [],
    }));
});

test('empty image scope still rejects incomplete price cursors', async () => {
    await assert.rejects(getEligibleProductPage({
        sequelize: {
            async query() {
                assert.fail('Unexpected listing query');
            }
        },
        seed: SEED,
        limit: 20,
        sort: 'price_asc',
        cursor: { score: 123, id: '1' },
        imageItemIds: [],
    }), /Missing sort value in price cursor/);
});

test('empty numbered catalogue returns an empty row array', async () => {
    const rows = await getEligibleProductPage({
        sequelize: {
            async query() {
                assert.fail('Unexpected listing query');
            }
        },
        seed: SEED,
        limit: 20,
        catalogOffset: 20,
        imageItemIds: [],
    });

    assert.deepEqual(rows, []);
});

test('empty brand eligibility scope avoids database queries', async () => {
    const rows = await getEligibleBrandIds({
        sequelize: {
            async query() {
                assert.fail('Unexpected brand query');
            }
        },
        campaigns: [],
        imageItemIds: [],
    });

    assert.deepEqual(rows, []);
});
