'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    validateMetaCatalog,
    resolveMinimumEligible
} = require('../services/metaCatalogGuard');

function rows(count) {
    return Array.from(
        { length: count },
        (_, index) => ({
            id: `sw-v-${index + 1}`,
            reasons: [],
            product: {
                id: `sw-v-${index + 1}`
            }
        })
    );
}

test('development defaults to minimum one', () => {
    assert.equal(
        resolveMinimumEligible({}),
        1
    );
});

test('production requires an explicit minimum', () => {
    assert.throws(() =>
        resolveMinimumEligible({
            NODE_ENV: 'production'
        }),
        /not configured/
    );
});

test('accepts configured minimum', () => {
    assert.equal(
        resolveMinimumEligible({
            META_CATALOG_MINIMUM_ELIGIBLE: '300'
        }),
        300
    );
});

test('rejects invalid minimum configurations', () => {
    for (const value of [
        '', '0', '-1', '1.5', 'abc',
        'Infinity', '9007199254740992'
    ]) {
        assert.throws(() =>
            resolveMinimumEligible({
                META_CATALOG_MINIMUM_ELIGIBLE: value
            })
        );
    }
});

test('accepts catalog above minimum', () => {
    assert.equal(
        validateMetaCatalog(
            rows(339), 0.95, 300
        ).eligible,
        339
    );
});

test('accepts catalog exactly at minimum', () => {
    assert.equal(
        validateMetaCatalog(
            rows(300), 0.95, 300
        ).eligible,
        300
    );
});

test('rejects healthy but unexpectedly small catalog', () => {
    assert.throws(() =>
        validateMetaCatalog(
            rows(20), 0.95, 300
        ),
        /below minimum/
    );
});

test('rejects invalid explicit minimum', () => {
    assert.throws(() =>
        validateMetaCatalog(
            rows(10), 0.95, 0
        ),
        /Invalid minimum/
    );
});
