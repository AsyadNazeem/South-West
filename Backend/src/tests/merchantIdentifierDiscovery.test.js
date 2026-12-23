'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    discoverIdentifier,
    discoverCatalogueIdentifiers,
    summarizeDiscovery
} = require('../services/merchantIdentifierDiscovery');

function product(brand, name, extra = {}) {
    return {
        brand,
        product_name: name,
        ...extra
    };
}

const examples = [
    ['Yesido', 'Yesido ST03 Stylus Pen', 'ST03'],
    ['Yesido', 'Yesido YSW14 Bluetooth Speaker', 'YSW14'],
    ['Plokama', 'Plokama PK9970 Tripod', 'PK9970'],
    ['Plokama', 'Plokama VM80 Pro Microphone', 'VM80 PRO'],
    ['R8', 'R8 1610 Wired Mouse', '1610'],
    ['LDNIO', 'LDNIO LC241C-65W Cable', 'LC241C-65W'],
    ['ONTEN', 'ONTEN OTN-UC952 Adapter', 'OTN-UC952'],
    ['Celebrat', 'Celebrat CB-41 Cable', 'CB-41'],
    ['UGREEN', 'UGREEN 50339 Adapter', '50339'],
    ['Anker', 'Anker A3138011 Boom 2 Speaker', 'A3138011'],
    ['ASUS', 'ASUS X1504VA-BQ4172 Laptop', 'X1504VA-BQ4172']
];

for (const [brand, name, expected] of examples) {
    test(`extracts ${brand}: ${expected}`, () => {
        const result = discoverIdentifier(product(brand, name));

        assert.equal(result.suggestedMpn, expected);
        assert.equal(result.status, 'candidate');
        assert.equal(result.automaticallyVerified, false);
    });
}

test('does not treat iPhone compatibility as case MPN', () => {
    const result = discoverIdentifier(
        product('Apple', 'iPhone 16 Pro Max Case')
    );

    assert.equal(result.suggestedMpn, null);
    assert.equal(result.status, 'manual_review');
});

test('Kingston requires exact part number verification', () => {
    const result = discoverIdentifier(
        product('Kingston', 'Kingston DTX 128GB Flash Drive')
    );

    assert.equal(result.suggestedMpn, null);
});

test('ignores technical specification tokens', () => {
    const result = discoverIdentifier(
        product('Yesido', 'Yesido USB3 IP68 100W Cable')
    );

    assert.equal(result.suggestedMpn, null);
});

test('does not overwrite existing identifiers', () => {
    const result = discoverIdentifier(
        product('Yesido', 'Yesido ST03 Stylus Pen', {
            verified_identifiers: { mpn: 'ST03' }
        })
    );

    assert.equal(result.status, 'existing_identifier');
});

test('flags ambiguous model candidates', () => {
    const result = discoverIdentifier(
        product('Yesido', 'Yesido ST03 ST04 Stylus Pen')
    );

    assert.equal(result.status, 'manual_review');
    assert.equal(result.candidates.length, 2);
});

test('flags shared model candidates', () => {
    const results = discoverCatalogueIdentifiers([
        product('Yesido', 'Yesido ST03 Black'),
        product('Yesido', 'Yesido ST03 White')
    ]);

    assert.ok(results.every(
        row => row.reason === 'SHARED_MODEL_CANDIDATE'
    ));
});

test('requires a brand', () => {
    const result = discoverIdentifier(
        product(null, 'BDH-1 Monitor Arm')
    );

    assert.equal(result.reason, 'MISSING_BRAND');
});

test('summarizes without claiming verification', () => {
    const rows = discoverCatalogueIdentifiers([
        product('Yesido', 'Yesido ST03 Stylus Pen'),
        product('Apple', 'iPhone Case')
    ]);

    const summary = summarizeDiscovery(rows);

    assert.equal(summary.total, 2);
    assert.equal(summary.candidates, 1);
    assert.equal(summary.manualReview, 1);
    assert.equal(summary.automaticallyVerified, 0);
});
