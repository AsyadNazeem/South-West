'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    validateMetaCatalog
} = require('../services/metaCatalogGuard');

function createRows(eligible, excluded, inactive = 0) {
    return [
        ...Array.from({ length: eligible }, (_, i) => ({
            id: `sw-v-${i + 1}`,
            product: { id: `sw-v-${i + 1}` },
            reasons: []
        })),
        ...Array.from({ length: excluded }, () => ({
            product: null,
            reasons: ['MISSING_VALID_IMAGE']
        })),
        ...Array.from({ length: inactive }, () => ({
            product: null,
            reasons: ['INACTIVE_PRODUCT']
        }))
    ];
}

test('accepts the current complete active catalog', () => {
    const result = validateMetaCatalog(
        createRows(339, 0, 4)
    );

    assert.equal(result.active, 339);
    assert.equal(result.eligible, 339);
    assert.equal(result.coverage, 1);
});

test('accepts coverage of exactly 95 percent', () => {
    const result = validateMetaCatalog(
        createRows(95, 5)
    );

    assert.equal(result.coverage, 0.95);
});

test('rejects coverage below 95 percent', () => {
    assert.throws(
        () => validateMetaCatalog(createRows(94, 6)),
        /Insufficient catalog coverage/
    );
});

test('rejects widespread image storage failure', () => {
    assert.throws(
        () => validateMetaCatalog(createRows(50, 289)),
        /Insufficient catalog coverage/
    );
});

test('rejects empty catalog snapshots', () => {
    assert.throws(
        () => validateMetaCatalog([]),
        /Empty catalog snapshot/
    );
});

test('rejects catalogs with no eligible products', () => {
    assert.throws(
        () => validateMetaCatalog(createRows(0, 339)),
        /No eligible active catalog products/
    );
});

test('excludes retired products from coverage calculation', () => {
    const result = validateMetaCatalog(
        createRows(300, 0, 43)
    );

    assert.equal(result.active, 300);
    assert.equal(result.coverage, 1);
});

test('rejects invalid coverage thresholds', () => {
    assert.throws(
        () => validateMetaCatalog(createRows(100, 0), 1.5),
        /Invalid catalog coverage threshold/
    );
});
