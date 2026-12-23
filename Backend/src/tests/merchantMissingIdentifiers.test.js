'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    evaluate,
    validPayload
} = require('../services/merchantOffers');

const flag = 'MERCHANT_ALLOW_MISSING_IDENTIFIERS';

function withMode(enabled, fn) {
    const previous = process.env[flag];
    process.env[flag] = String(enabled);

    try {
        return fn();
    } finally {
        if (previous === undefined) {
            delete process.env[flag];
        } else {
            process.env[flag] = previous;
        }
    }
}

function fixture() {
    return {
        item: {
            is_active: 1,
            item_name: 'Example USB Charger',
            description: 'USB charging accessory.',
            slug: 'example-usb-charger',
            public_id: '12345678-1234-1234-1234-123456789abc',
            condition: 'NEW',
            shipping_weight: 1,
            shipping_weight_unit: 'kg',
            shipping_weight_verified: true
        },
        variant: {
            id: 101,
            is_active: 1,
            variant_sku: 'TEST-101',
            variant_name: 'Standard'
        },
        price: {
            final_price: 2500,
            original_price: 2500,
            currency: 'LKR',
            payment_method: 'cash'
        },
        brand: 'Example Brand',
        images: [
            'https://api.southwest.lk/uploads/example.webp'
        ],
        review: null,
        stock: 5,
        groupSize: 1,
        verifiedGroup: false
    };
}

function policy() {
    return {
        shipping: true,
        crawl: true,
        returns: true,
        confirmation: {
            enabled: false,
            threshold: 100000
        }
    };
}

function relaxed(row = fixture(), p = policy()) {
    return withMode(true, () => evaluate(row, p));
}

test('strict mode still requires identifiers', () => {
    const result = withMode(false, () =>
        evaluate(fixture(), policy())
    );

    assert.equal(result.payload, undefined);
    assert.ok(result.reasons.some(
        r => r.code === 'UNVERIFIED_IDENTIFIER'
    ));
});

test('relaxed mode accepts missing review', () => {
    const result = relaxed();

    assert.ok(result.payload);
    assert.equal(result.reasons.length, 0);

    const a = result.payload.productAttributes;

    assert.equal(a.brand, 'Example Brand');
    assert.equal(a.gtins, undefined);
    assert.equal(a.mpn, undefined);
    assert.equal(a.identifierExists, undefined);
});

test('missing brand is not fabricated', () => {
    const row = fixture();
    row.brand = null;

    const result = relaxed(row);

    assert.ok(result.payload);
    assert.equal(
        result.payload.productAttributes.brand,
        undefined
    );
});

test('verified GTIN and MPN are preserved', () => {
    const row = fixture();

    row.review = {
        gtin: '4006381333931',
        mpn: 'MODEL-101',
        dimensions: {}
    };

    const result = relaxed(row);

    assert.ok(result.payload);

    assert.deepEqual(
        result.payload.productAttributes.gtins,
        ['4006381333931']
    );

    assert.equal(
        result.payload.productAttributes.mpn,
        'MODEL-101'
    );
});

test('invalid GTIN is omitted', () => {
    const row = fixture();

    row.review = {
        gtin: '1234567890123'
    };

    const result = relaxed(row);

    assert.ok(result.payload);
    assert.equal(
        result.payload.productAttributes.gtins,
        undefined
    );
});

test('MPN without brand is omitted', () => {
    const row = fixture();
    row.brand = null;
    row.review = {mpn: 'MODEL-101'};

    const result = relaxed(row);

    assert.ok(result.payload);
    assert.equal(
        result.payload.productAttributes.mpn,
        undefined
    );
});

test('false identifier declarations remain prohibited', () => {
    const payload = relaxed().payload;

    payload.productAttributes.identifierExists = false;

    assert.equal(
        withMode(true, () => validPayload(payload)),
        false
    );
});

test('invalid supplied GTIN attributes are rejected', () => {
    for (const value of [
        null, false, '', [], ['1234567890123']
    ]) {
        const payload = relaxed().payload;
        payload.productAttributes.gtins = value;

        assert.equal(
            withMode(true, () => validPayload(payload)),
            false
        );
    }
});

test('strict validator rejects relaxed payload', () => {
    const payload = relaxed().payload;

    assert.equal(
        withMode(false, () => validPayload(payload)),
        false
    );
});

const safeguards = [
    [
        'INACTIVE_PRODUCT',
        row => {row.item.is_active = 0;}
    ],
    [
        'INACTIVE_VARIANT',
        row => {row.variant.is_active = 0;}
    ],
    [
        'INVALID_PRICE',
        row => {row.price.final_price = 0;}
    ],
    [
        'MISSING_VALID_IMAGE',
        row => {row.images = [];}
    ],
    [
        'INVALID_VARIANT_URL',
        row => {row.item.slug = '../invalid';}
    ],
    [
        'INVALID_CONDITION',
        row => {row.item.condition = 'UNKNOWN';}
    ],
    [
        'UNSUPPORTED_VARIANT_GROUP',
        row => {row.groupSize = 2;}
    ],
    [
        'SHIPPING_WEIGHT_UNVERIFIED',
        row => {row.item.shipping_weight_verified = false;}
    ],
    [
        'SHIPPING_CONFIGURATION_MISSING',
        (row, p) => {p.shipping = false;}
    ],
    [
        'CRAWL_VALIDATION_REQUIRED',
        (row, p) => {p.crawl = false;}
    ],
    [
        'RETURN_POLICY_REVIEW_REQUIRED',
        (row, p) => {p.returns = false;}
    ],
    [
        'STOCK_CONFIRMATION_REQUIRED',
        (row, p) => {
            p.confirmation.enabled = true;
            p.confirmation.threshold = 1000;
        }
    ],
    [
        'MISSING_PRODUCT_CONTENT',
        row => {row.item.description = '';}
    ]
];

for (const [code, mutate] of safeguards) {
    test(`relaxed mode retains ${code}`, () => {
        const row = fixture();
        const p = policy();

        mutate(row, p);

        const result = relaxed(row, p);

        assert.equal(result.payload, undefined);
        assert.ok(
            result.reasons.some(r => r.code === code)
        );
    });
}
