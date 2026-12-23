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


const groupingFlag = 'MERCHANT_AUTO_VARIANT_DIMENSIONS';

function withGrouping(enabled, fn) {
    const previous = process.env[groupingFlag];
    process.env[groupingFlag] = String(enabled);

    try {
        return withMode(true, fn);
    } finally {
        if (previous === undefined) {
            delete process.env[groupingFlag];
        } else {
            process.env[groupingFlag] = previous;
        }
    }
}

function groupedRow() {
    const row = fixture();

    row.item.item_name = 'Example USB Cable';
    row.variant.variant_name = 'USB Cable 2M';
    row.groupSize = 2;
    row.inferredDimensions = {size: '2 m'};

    return row;
}

function codes(result) {
    return result.reasons.map(reason => reason.code);
}

test('automatic grouping disabled by default', () => {
    withGrouping(false, () => {
        const result = evaluate(groupedRow(), policy());

        assert.ok(
            codes(result).includes('UNSUPPORTED_VARIANT_GROUP')
        );
        assert.equal(result.payload, undefined);
    });
});

test('automatic grouping generates valid Merchant payload', () => {
    withGrouping(true, () => {
        const result = evaluate(groupedRow(), policy());

        assert.deepEqual(result.reasons, []);
        assert.ok(validPayload(result.payload));

        const attributes = result.payload.productAttributes;

        assert.equal(attributes.size, '2 m');
        assert.equal(
            attributes.itemGroupId,
            'sw-p-12345678-1234-1234-1234-123456789abc'
        );
        assert.equal(result.offerId, 'sw-v-101');
        assert.ok(attributes.link.endsWith('?variant=101'));
        assert.ok(attributes.title.includes('USB Cable 2M'));
    });
});

test('manual dimensions take priority over inferred dimensions', () => {
    withGrouping(true, () => {
        const row = groupedRow();

        row.review = {
            mpn: 'TEST-CABLE',
            evidence: 'Manufacturer packaging',
            dimensions: {size: '3 m'}
        };

        row.verifiedGroup = true;

        const result = evaluate(row, policy());

        assert.deepEqual(result.reasons, []);
        assert.equal(
            result.payload.productAttributes.size,
            '3 m'
        );
        assert.equal(
            result.payload.productAttributes.mpn,
            'TEST-CABLE'
        );
    });
});

test('manual groups work when automation is disabled', () => {
    withGrouping(false, () => {
        const row = groupedRow();

        row.review = {
            mpn: 'TEST-CABLE',
            dimensions: {size: '2 m'}
        };

        row.verifiedGroup = true;

        const result = evaluate(row, policy());

        assert.deepEqual(result.reasons, []);
        assert.equal(
            result.payload.productAttributes.size,
            '2 m'
        );
    });
});

test('missing inferred dimensions remain blocked', () => {
    withGrouping(true, () => {
        const row = groupedRow();
        row.inferredDimensions = null;

        const result = evaluate(row, policy());

        assert.ok(
            codes(result).includes('UNSUPPORTED_VARIANT_GROUP')
        );
        assert.equal(result.payload, undefined);
    });
});

test('single variant does not receive unnecessary group ID', () => {
    withGrouping(true, () => {
        const row = groupedRow();
        row.groupSize = 1;

        const result = evaluate(row, policy());

        assert.deepEqual(result.reasons, []);
        assert.equal(
            result.payload.productAttributes.itemGroupId,
            undefined
        );
    });
});

test('inferred grouping does not fabricate identifiers', () => {
    withGrouping(true, () => {
        const result = evaluate(groupedRow(), policy());
        const attributes = result.payload.productAttributes;

        assert.equal(attributes.gtin, undefined);
        assert.equal(attributes.gtins, undefined);
        assert.equal(attributes.mpn, undefined);
        assert.equal(attributes.identifierExists, undefined);
    });
});

test('inferred grouping preserves strict identifier mode', () => {
    withGrouping(true, () => {
        withMode(false, () => {
            const result = evaluate(groupedRow(), policy());

            assert.ok(
                codes(result).includes('UNVERIFIED_IDENTIFIER')
            );
        });
    });
});

const safeguards = [
    [
        'INACTIVE_PRODUCT',
        row => { row.item.is_active = 0; }
    ],
    [
        'INACTIVE_VARIANT',
        row => { row.variant.is_active = 0; }
    ],
    [
        'INVALID_PRICE',
        row => { row.price.final_price = 0; }
    ],
    [
        'MISSING_VALID_IMAGE',
        row => { row.images = []; }
    ],
    [
        'SHIPPING_WEIGHT_UNVERIFIED',
        row => { row.item.shipping_weight_verified = false; }
    ],
    [
        'STOCK_CONFIRMATION_REQUIRED',
        (row, p) => {
            p.confirmation.enabled = true;
            p.confirmation.threshold = 1000;
        }
    ],
    [
        'CRAWL_VALIDATION_REQUIRED',
        (row, p) => { p.crawl = false; }
    ],
    [
        'RETURN_POLICY_REVIEW_REQUIRED',
        (row, p) => { p.returns = false; }
    ],
    [
        'SHIPPING_CONFIGURATION_MISSING',
        (row, p) => { p.shipping = false; }
    ]
];

for (const [code, mutate] of safeguards) {
    test(`automatic grouping preserves ${code}`, () => {
        withGrouping(true, () => {
            const row = groupedRow();
            const p = policy();

            mutate(row, p);

            const result = evaluate(row, p);

            assert.ok(codes(result).includes(code));
            assert.equal(result.payload, undefined);
        });
    });
}

const {
    inferPhoneCaseGroup
} = require('../services/merchantVariantDimensions');

test('separate iPhone compatibility families', () => {
    const item = {
        item_name: 'Apple iPhone 15/Pro/Pro Max Silicone Case'
    };

    const group = inferPhoneCaseGroup(item, [
        {id: 1, variant_name: 'Iphone 15 Black'},
        {id: 2, variant_name: 'Iphone 15 Blue'},
        {id: 3, variant_name: 'Iphone 15 Pro Black'},
        {id: 4, variant_name: 'Iphone 15Pro Max Black'}
    ]);

    assert.equal(group.size, 4);

    assert.equal(
        group.get('1').groupSuffix,
        group.get('2').groupSuffix
    );

    assert.notEqual(
        group.get('1').groupSuffix,
        group.get('3').groupSuffix
    );

    assert.notEqual(
        group.get('3').groupSuffix,
        group.get('4').groupSuffix
    );

    assert.deepEqual(
        group.get('2').dimensions,
        {color: 'blue'}
    );
});

test('support existing iPhone naming variations', () => {
    const group = inferPhoneCaseGroup({
        item_name: 'Apple iPhone 12/Pro/Pro Max Silicone Case'
    }, [
        {id: 1, variant_name: 'I Phone 12 Black'},
        {id: 2, variant_name: 'I Phone 12 Pro MaxMaroon'}
    ]);

    assert.ok(group);
    assert.equal(
        group.get('2').groupSuffix,
        'iphone-12-promax'
    );
});

test('reject duplicate compatibility and colour', () => {
    const group = inferPhoneCaseGroup({
        item_name: 'Apple iPhone 15 Silicone Case'
    }, [
        {id: 1, variant_name: 'iPhone 15 Grey'},
        {id: 2, variant_name: 'iPhone 15 Gray'}
    ]);

    assert.equal(group, null);
});

test('reject unknown phone case colours', () => {
    const group = inferPhoneCaseGroup({
        item_name: 'Apple iPhone 15 Silicone Case'
    }, [
        {id: 1, variant_name: 'iPhone 15 Black'},
        {id: 2, variant_name: 'iPhone 15 Unknown'}
    ]);

    assert.equal(group, null);
});

function phoneCaseRow(id = 200) {
    const row = groupedRow();

    row.item.id = id;
    row.item.item_name =
        'Apple iPhone 15/Pro/Pro Max Silicone Case';

    row.brand = 'Apple';
    row.variant.variant_name = 'iPhone 15 Pro Black';
    row.inferredDimensions = {color: 'black'};
    row.inferredGroupSuffix = 'iphone-15-pro';

    return row;
}

test('confirmed third-party case omits Apple brand', () => {
    withGrouping(true, () => {
        const result = evaluate(phoneCaseRow(), policy());

        assert.deepEqual(result.reasons, []);

        const attributes = result.payload.productAttributes;

        assert.equal(attributes.brand, undefined);
        assert.equal(attributes.color, 'black');
        assert.equal(attributes.mpn, undefined);
        assert.equal(attributes.identifierExists, undefined);

        assert.match(
            attributes.itemGroupId,
            /^sw-g-[a-f0-9]{40}$/
        );

        assert.ok(attributes.itemGroupId.length <= 50);

        assert.ok(validPayload(result.payload));
    });
});

test('unconfirmed future Apple products retain brand', () => {
    withGrouping(true, () => {
        const result = evaluate(
            phoneCaseRow(9999),
            policy()
        );

        assert.deepEqual(result.reasons, []);
        assert.equal(
            result.payload.productAttributes.brand,
            'Apple'
        );
    });
});

test('third-party case preserves stock safeguard', () => {
    withGrouping(true, () => {
        const row = phoneCaseRow();
        const p = policy();

        p.confirmation.enabled = true;
        p.confirmation.threshold = 1000;

        const result = evaluate(row, p);

        assert.ok(
            codes(result).includes(
                'STOCK_CONFIRMATION_REQUIRED'
            )
        );

        assert.equal(result.payload, undefined);
    });
});

const {
    inferTechnicalGroup
} = require('../services/merchantVariantDimensions');

function withTechnical(enabled, fn) {
    const flag = 'MERCHANT_TECHNICAL_VARIANT_OPTIONS';
    const previous = process.env[flag];

    process.env[flag] = String(enabled);

    try {
        return withGrouping(true, fn);
    } finally {
        if (previous === undefined) {
            delete process.env[flag];
        } else {
            process.env[flag] = previous;
        }
    }
}

function technicalRow() {
    const row = groupedRow();

    row.item.id = 66;
    row.item.item_name = '8GB RAM';
    row.variant.variant_name = 'DDR4 32';
    row.inferredDimensions = null;

    row.inferredVariantOptions = [
        {name: 'Model', value: 'DDR4 32'}
    ];

    return row;
}

test('technical grouping preserves actual catalogue labels', () => {
    const group = inferTechnicalGroup(
        {id: 66, item_name: '8GB RAM'},
        [
            {id: 70, variant_name: 'DDR3 16'},
            {id: 71, variant_name: 'DDR4 26'},
            {id: 72, variant_name: 'DDR4 32'}
        ]
    );

    assert.equal(group.size, 3);

    assert.deepEqual(
        group.get('72').variantOptions,
        [{name: 'Model', value: 'DDR4 32'}]
    );
});

test('technical grouping rejects unknown product records', () => {
    assert.equal(
        inferTechnicalGroup(
            {id: 9999, item_name: '8GB RAM'},
            [
                {id: 1, variant_name: 'DDR4'},
                {id: 2, variant_name: 'DDR5'}
            ]
        ),
        null
    );
});

test('technical grouping rejects duplicate labels', () => {
    assert.equal(
        inferTechnicalGroup(
            {id: 66, item_name: '8GB RAM'},
            [
                {id: 1, variant_name: 'DDR4'},
                {id: 2, variant_name: 'ddr4'}
            ]
        ),
        null
    );
});

test('technical grouping rejects duplicate variant IDs', () => {
    assert.equal(
        inferTechnicalGroup(
            {id: 66, item_name: '8GB RAM'},
            [
                {id: 1, variant_name: 'DDR4'},
                {id: 1, variant_name: 'DDR5'}
            ]
        ),
        null
    );
});

test('technical grouping rejects battery pack inference', () => {
    assert.equal(
        inferTechnicalGroup(
            {id: 4, item_name: 'AAA Battery'},
            [
                {id: 4, variant_name: '1 pcs'},
                {id: 238, variant_name: '4 pcs'}
            ]
        ),
        null
    );
});

test('technical options disabled remain blocked', () => {
    withTechnical(false, () => {
        const result = evaluate(technicalRow(), policy());

        assert.ok(
            codes(result).includes('UNSUPPORTED_VARIANT_GROUP')
        );

        assert.equal(result.payload, undefined);
    });
});

test('technical options generate valid Merchant payload', () => {
    withTechnical(true, () => {
        const result = evaluate(technicalRow(), policy());

        assert.deepEqual(result.reasons, []);
        assert.ok(validPayload(result.payload));

        const attributes = result.payload.productAttributes;

        assert.deepEqual(
            attributes.variantOptions,
            [{name: 'Model', value: 'DDR4 32'}]
        );

        assert.ok(attributes.itemGroupId.length <= 50);
        assert.equal(attributes.size, undefined);
        assert.equal(attributes.color, undefined);
        assert.equal(attributes.mpn, undefined);
    });
});

test('technical grouping preserves verified dimensions', () => {
    withTechnical(true, () => {
        const row = technicalRow();

        row.review = {
            mpn: 'VERIFIED-MODEL',
            dimensions: {color: 'black'}
        };

        row.verifiedGroup = true;

        const result = evaluate(row, policy());

        assert.deepEqual(result.reasons, []);
        assert.equal(
            result.payload.productAttributes.color,
            'black'
        );

        assert.equal(
            result.payload.productAttributes.variantOptions,
            undefined
        );
    });
});

test('technical grouping preserves stock confirmation', () => {
    withTechnical(true, () => {
        const p = policy();

        p.confirmation.enabled = true;
        p.confirmation.threshold = 1000;

        const result = evaluate(technicalRow(), p);

        assert.ok(
            codes(result).includes(
                'STOCK_CONFIRMATION_REQUIRED'
            )
        );

        assert.equal(result.payload, undefined);
    });
});

test('technical grouping rejects invalid prices', () => {
    withTechnical(true, () => {
        const row = technicalRow();
        row.price.final_price = 0;

        const result = evaluate(row, policy());

        assert.ok(codes(result).includes('INVALID_PRICE'));
        assert.equal(result.payload, undefined);
    });
});

test('payload rejects oversized group IDs', () => {
    withTechnical(true, () => {
        const result = evaluate(technicalRow(), policy());

        assert.ok(result.payload);

        result.payload.productAttributes.itemGroupId =
            'x'.repeat(51);

        assert.equal(validPayload(result.payload), false);
    });
});

test('payload rejects empty technical option values', () => {
    withTechnical(true, () => {
        const result = evaluate(technicalRow(), policy());

        assert.ok(result.payload);

        result.payload.productAttributes.variantOptions = [
            {name: 'Model', value: ''}
        ];

        assert.equal(validPayload(result.payload), false);
    });
});
