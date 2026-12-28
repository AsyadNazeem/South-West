'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    formatPrice,
    buildImageUrl,
    formatSalePeriod,
    evaluateMetaProduct,
    summarizeMetaCatalog
} = require('../services/metaCatalog');

const confirmation = {
    enabled: false,
    threshold: 100000
};

function createRow() {
    return {
        item: {
            id: 10,
            item_name: 'Samsung Monitor',
            description: '<p>Full HD Monitor</p>',
            slug: 'samsung-monitor',
            public_id: '12345678-1234-1234-1234-123456789012',
            condition: 'new',
            is_active: true
        },
        variant: {
            id: 125,
            item_id: 10,
            variant_sku: 'SAM-MON-125',
            variant_name: '27 Inch',
            is_active: true
        },
        price: {
            original_price: 50000,
            final_price: 50000,
            currency: 'LKR',
            payment_method: 'cash'
        },
        brand: 'Samsung',
        images: [
            'https://api.southwest.lk/uploads/monitor.jpg'
        ],
        stock: 5,
        groupSize: 1
    };
}

test('formats LKR prices correctly', () => {
    assert.equal(formatPrice(50000), '50000.00 LKR');
    assert.equal(formatPrice(12500.5), '12500.50 LKR');
});

test('rejects invalid prices', () => {
    for (const value of [0, -100, null, undefined, NaN, Infinity]) {
        assert.equal(formatPrice(value), null);
    }
});

test('builds encoded public image URLs', () => {
    assert.equal(
        buildImageUrl('items/images/test image.jpg'),
        'https://api.southwest.lk/uploads/items/images/test%20image.jpg'
    );
});

test('includes a valid active product', () => {
    const result = evaluateMetaProduct(createRow(), confirmation);

    assert.deepEqual(result.reasons, []);
    assert.ok(result.product);
    assert.equal(result.product.id, 'sw-v-125');
    assert.equal(result.product.brand, 'Samsung');
    assert.equal(result.product.condition, 'new');
});

test('generates the correct variant product URL', () => {
    const result = evaluateMetaProduct(createRow(), confirmation);

    assert.equal(
        result.product.link,
        'https://southwest.lk/product/samsung-monitor-12345678-1234-1234-1234-123456789012?variant=125'
    );
});

test('sanitizes HTML descriptions', () => {
    const result = evaluateMetaProduct(createRow(), confirmation);

    assert.equal(result.product.description, 'Full HD Monitor');
});

test('excludes inactive products', () => {
    const row = createRow();
    row.item.is_active = false;

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product, null);
    assert.ok(result.reasons.includes('INACTIVE_PRODUCT'));
});

test('excludes inactive variants', () => {
    const row = createRow();
    row.variant.is_active = false;

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product, null);
    assert.ok(result.reasons.includes('INACTIVE_VARIANT'));
});

test('excludes products without valid images', () => {
    const row = createRow();
    row.images = [];

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product, null);
    assert.ok(result.reasons.includes('MISSING_VALID_IMAGE'));
});

test('includes valid products without a brand', () => {
    for (const brand of [null, undefined, '', '   ']) {
        const row = createRow();
        row.brand = brand;

        const result = evaluateMetaProduct(row, confirmation);

        assert.deepEqual(result.reasons, []);
        assert.ok(result.product);
        assert.equal(result.product.brand, '');
    }
});

test('missing brand does not bypass other eligibility checks', () => {
    const row = createRow();
    row.brand = null;
    row.images = [];
    row.price = undefined;
    row.item.is_active = false;

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product, null);
    assert.ok(result.reasons.includes('INACTIVE_PRODUCT'));
    assert.ok(result.reasons.includes('INVALID_PRICE'));
    assert.ok(result.reasons.includes('MISSING_VALID_IMAGE'));
    assert.ok(!result.reasons.includes('MISSING_BRAND'));
});

test('excludes products without descriptions', () => {
    const row = createRow();
    row.item.description = '';

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product, null);
    assert.ok(result.reasons.includes('MISSING_PRODUCT_CONTENT'));
});

test('excludes products without prices', () => {
    const row = createRow();
    row.price = undefined;

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product, null);
    assert.ok(result.reasons.includes('INVALID_PRICE'));
});

test('rejects non-LKR prices', () => {
    const row = createRow();
    row.price.currency = 'USD';

    const result = evaluateMetaProduct(row, confirmation);

    assert.ok(result.reasons.includes('INVALID_PRICE'));
});

test('rejects non-cash prices', () => {
    const row = createRow();
    row.price.payment_method = 'card';

    const result = evaluateMetaProduct(row, confirmation);

    assert.ok(result.reasons.includes('INVALID_PRICE'));
});

test('rejects final prices above original prices', () => {
    const row = createRow();
    row.price.final_price = 60000;

    const result = evaluateMetaProduct(row, confirmation);

    assert.ok(result.reasons.includes('INVALID_PRICE'));
});

test('maps regular prices correctly', () => {
    const result = evaluateMetaProduct(createRow(), confirmation);

    assert.equal(result.product.price, '50000.00 LKR');
    assert.equal(result.product.sale_price, '');
});

test('maps discounted prices correctly', () => {
    const row = createRow();
    row.price.final_price = 45000;

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product.price, '50000.00 LKR');
    assert.equal(result.product.sale_price, '45000.00 LKR');
});

test('marks available products as in stock', () => {
    const result = evaluateMetaProduct(createRow(), confirmation);

    assert.equal(result.product.availability, 'in stock');
});

test('retains out-of-stock products', () => {
    const row = createRow();
    row.stock = 0;

    const result = evaluateMetaProduct(row, confirmation);

    assert.ok(result.product);
    assert.equal(result.product.availability, 'out of stock');
});

test('rejects invalid stock quantities', () => {
    const row = createRow();
    row.stock = -1;

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product, null);
    assert.ok(result.reasons.includes('INVALID_STOCK'));
});

test('includes purchasable products requiring stock confirmation', () => {
    const row = createRow();

    const result = evaluateMetaProduct(row, {
        enabled: true,
        threshold: 40000
    });

    assert.ok(result.product);
    assert.deepEqual(result.reasons, []);
    assert.equal(result.product.availability, 'in stock');
    assert.equal(result.product.price, '50000.00 LKR');
});

test('allows products below stock confirmation threshold', () => {
    const result = evaluateMetaProduct(createRow(), {
        enabled: true,
        threshold: 100000
    });

    assert.ok(result.product);
});

test('groups products with multiple active variants', () => {
    const row = createRow();
    row.groupSize = 2;

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(
        result.product.item_group_id,
        'sw-p-12345678-1234-1234-1234-123456789012'
    );

    assert.equal(
        result.product.title,
        'Samsung Monitor - 27 Inch'
    );
});

test('does not group single-variant products', () => {
    const result = evaluateMetaProduct(createRow(), confirmation);

    assert.equal(result.product.item_group_id, '');
});

test('exports an optional product video URL', () => {
    const row = createRow();
    row.videoUrl = 'https://cdn.example.test/items/videos/' +
        '12345678-1234-1234-1234-123456789012.webm';

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(
        result.product['video[0].url'],
        row.videoUrl
    );
});

test('leaves the product video URL empty when no video exists', () => {
    const result = evaluateMetaProduct(createRow(), confirmation);

    assert.equal(result.product['video[0].url'], '');
});

test('maps additional product images', () => {
    const row = createRow();

    row.images.push(
        'https://api.southwest.lk/uploads/monitor-side.jpg',
        'https://api.southwest.lk/uploads/monitor-back.jpg'
    );

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product.image_link, row.images[0]);
    assert.equal(
        result.product.additional_image_link,
        row.images.slice(1).join(',')
    );
});

test('rejects invalid product conditions', () => {
    const row = createRow();
    row.item.condition = 'unknown';

    const result = evaluateMetaProduct(row, confirmation);

    assert.ok(result.reasons.includes('INVALID_CONDITION'));
});

test('rejects invalid public product identifiers', () => {
    const row = createRow();
    row.item.public_id = 'invalid';

    const result = evaluateMetaProduct(row, confirmation);

    assert.ok(result.reasons.includes('INVALID_PRODUCT_URL'));
});

test('summarizes included and excluded products', () => {
    const valid = evaluateMetaProduct(createRow(), confirmation);

    const row = createRow();
    row.item.is_active = false;

    const invalid = evaluateMetaProduct(row, confirmation);

    assert.deepEqual(
        summarizeMetaCatalog([valid, invalid]),
        {
            variants: 2,
            eligible: 1,
            excluded: 1,
            reasons: {
                INACTIVE_PRODUCT: 1
            }
        }
    );
});


test('formats valid campaign sale periods', () => {
    assert.equal(
        formatSalePeriod({
            start_date: '2026-12-20T00:00:00+05:30',
            end_date: '2026-12-26T00:00:00+05:30'
        }),
        '2026-12-19T18:30:00.000Z/2026-12-25T18:30:00.000Z'
    );
});

test('rejects missing or invalid campaign dates', () => {
    assert.equal(formatSalePeriod(null), '');
    assert.equal(formatSalePeriod({}), '');

    assert.equal(formatSalePeriod({
        start_date: 'invalid',
        end_date: 'invalid'
    }), '');
});

test('rejects reversed campaign periods', () => {
    assert.equal(formatSalePeriod({
        start_date: '2026-12-26T00:00:00Z',
        end_date: '2026-12-20T00:00:00Z'
    }), '');
});

test('maps campaign dates for discounted products', () => {
    const row = createRow();

    row.price.final_price = 45000;

    row.campaign = {
        start_date: '2026-12-20T00:00:00Z',
        end_date: '2026-12-26T00:00:00Z'
    };

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product.sale_price, '45000.00 LKR');

    assert.equal(
        result.product.sale_price_effective_date,
        '2026-12-20T00:00:00.000Z/2026-12-26T00:00:00.000Z'
    );
});

test('does not export campaign dates without a discount', () => {
    const row = createRow();

    row.campaign = {
        start_date: '2026-12-20T00:00:00Z',
        end_date: '2026-12-26T00:00:00Z'
    };

    const result = evaluateMetaProduct(row, confirmation);

    assert.equal(result.product.sale_price, '');
    assert.equal(result.product.sale_price_effective_date, '');
});
