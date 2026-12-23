'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    discoverIdentifier
} = require('../services/merchantIdentifierDiscovery');

const {
    trustedSource
} = require('../services/merchantIdentifierSources');

const {
    matchManufacturerEvidence,
    verifyCatalogueIdentifiers
} = require('../services/merchantIdentifierVerification');

const now = Date.parse('2026-12-23T12:00:00Z');

// Reserved example domain used only for offline tests.

const registry = {
    ldnio: ['manufacturer.example']
};

const options = {registry, now};

function catalogue(overrides = {}, reasons = []) {
    return {
        offerId: 'sw-v-100',
        review: {
            variant_id: 100,
            brand: 'LDNIO',
            product_name: 'LDNIO SC10610 Power Socket',
            product_active: true,
            variant_active: true,
            ...overrides
        },
        reasons
    };
}

function candidate(overrides = {}) {
    return {
        ...discoverIdentifier(catalogue()),
        ...overrides
    };
}

function record(overrides = {}) {
    return {
        brand: 'LDNIO',
        mpn: 'SC10610',
        productName: 'SC10610 Power Socket',
        sourceUrl:
            'https://manufacturer.example/products/sc10610',
        checkedAt: '2026-12-23T11:00:00Z',
        ...overrides
    };
}

test('extracts Plokama WM models', () => {
    const result = discoverIdentifier(catalogue({
        brand: 'Plokama',
        product_name: 'Plokama WM80 Microphone'
    }));

    assert.equal(result.suggestedMpn, 'WM80');
});

test('extracts HP laptop models', () => {
    const result = discoverIdentifier(catalogue({
        brand: 'HP',
        product_name: 'HP 15-fd2050wm Laptop'
    }));

    assert.equal(result.suggestedMpn, '15-FD2050WM');
});

test('excludes inactive products', () => {
    const result = discoverIdentifier(catalogue({
        product_active: false
    }));

    assert.equal(result.reason, 'INACTIVE_CATALOGUE_ENTRY');
    assert.equal(result.suggestedMpn, null);
});

test('excludes inactive variants', () => {
    const result = discoverIdentifier(catalogue({
        variant_active: 0
    }));

    assert.equal(result.verificationPriority, 'excluded');
});

test('excludes test products', () => {
    const result = discoverIdentifier(catalogue({
        product_name: 'test',
        variant_name: 'W12 Pro'
    }));

    assert.equal(result.reason, 'TEST_CATALOGUE_ENTRY');
});

test('rejects inherited brand properties', () => {
    for (const brand of ['constructor', '__proto__']) {
        assert.equal(
            discoverIdentifier(catalogue({brand})).reason,
            'NO_BRAND_RULE'
        );
    }
});

test('preserves existing identifiers', () => {
    const result = discoverIdentifier(catalogue({
        verified_identifiers: {mpn: 'SC10610'}
    }));

    assert.equal(result.status, 'existing_identifier');
});

test('prioritizes identifier-only restrictions', () => {
    const result = discoverIdentifier(catalogue({}, [
        {code: 'UNVERIFIED_IDENTIFIER'}
    ]));

    assert.equal(result.verificationPriority, 'high');
});

test('defers other eligibility blockers', () => {
    const result = discoverIdentifier(catalogue({}, [
        {code: 'UNVERIFIED_IDENTIFIER'},
        {code: 'UNSUPPORTED_VARIANT_GROUP'}
    ]));

    assert.equal(result.verificationPriority, 'deferred');
});

test('source registry rejects unapproved websites', () => {
    assert.equal(
        trustedSource('LDNIO', record().sourceUrl),
        null
    );
});

test('accepts an explicitly trusted HTTPS source', () => {
    assert.equal(
        trustedSource('LDNIO', record().sourceUrl, registry),
        record().sourceUrl
    );
});

test('rejects untrusted and deceptive URLs', () => {
    for (const url of [
        'http://manufacturer.example/product',
        'https://manufacturer.example.evil.example/product',
        'https://manufacturer.example@evil.example/product',
        'https://manufacturer.example:8443/product',
        'https://southwest.lk/product/test'
    ]) {
        assert.equal(
            trustedSource('LDNIO', url, registry),
            null
        );
    }
});

test('exact model match creates an evidence candidate', () => {
    const result = matchManufacturerEvidence(
        candidate(), [record()], options
    );

    assert.equal(result.status, 'evidence_candidate');
    assert.equal(result.evidence.length, 1);
    assert.match(result.evidenceFingerprint, /^[a-f0-9]{64}$/);
    assert.equal(result.automaticallyVerified, false);
    assert.equal(result.requiresApproval, true);
});

test('rejects incorrect manufacturer brand', () => {
    const result = matchManufacturerEvidence(
        candidate(),
        [record({brand: 'Other'})],
        options
    );

    assert.equal(result.reason, 'NO_TRUSTED_MODEL_MATCH');
});

test('rejects partial and different model numbers', () => {
    for (const mpn of ['SC1061', 'SC10610PRO', 'SC10610A']) {
        const result = matchManufacturerEvidence(
            candidate(), [record({mpn})], options
        );

        assert.equal(result.reason, 'NO_TRUSTED_MODEL_MATCH');
    }
});

test('rejects evidence from untrusted domains', () => {
    const result = matchManufacturerEvidence(
        candidate(),
        [record({sourceUrl: 'https://other.example/product'})],
        options
    );

    assert.equal(result.reason, 'NO_TRUSTED_MODEL_MATCH');
});

test('rejects stale and future evidence', () => {
    for (const checkedAt of [
        '2026-01-01T00:00:00Z',
        '2027-01-01T00:00:00Z',
        'invalid'
    ]) {
        const result = matchManufacturerEvidence(
            candidate(), [record({checkedAt})], options
        );

        assert.equal(result.reason, 'NO_TRUSTED_MODEL_MATCH');
    }
});

test('conflicting records require manual review', () => {
    const result = matchManufacturerEvidence(
        candidate(),
        [
            record(),
            record({productName: 'Different Product'})
        ],
        options
    );

    assert.equal(
        result.reason,
        'CONFLICTING_MANUFACTURER_RECORDS'
    );

    assert.equal(result.automaticallyVerified, false);
});

test('existing identifiers cannot enter verification', () => {
    const result = matchManufacturerEvidence(
        candidate({status: 'existing_identifier'}),
        [record()],
        options
    );

    assert.equal(result.reason, 'CANDIDATE_NOT_ELIGIBLE');
});

test('deferred candidates do not enter approval queue', () => {
    const result = matchManufacturerEvidence(
        candidate({verificationPriority: 'deferred'}),
        [record()],
        options
    );

    assert.equal(result.reason, 'OTHER_ELIGIBILITY_BLOCKERS');
});

test('duplicate evidence is deduplicated', () => {
    const result = matchManufacturerEvidence(
        candidate(),
        [record(), record()],
        options
    );

    assert.equal(result.evidence.length, 1);
});

test('bulk matching preserves candidate order', () => {
    const results = verifyCatalogueIdentifiers(
        [
            candidate(),
            candidate({
                offerId: 'sw-v-101',
                suggestedMpn: 'UNKNOWN'
            })
        ],
        [record()],
        options
    );

    assert.equal(results.length, 2);
    assert.equal(results[0].status, 'evidence_candidate');
    assert.equal(results[1].status, 'manual_review');
    assert.ok(results.every(r => !r.automaticallyVerified));
});


test('default registry accepts official LDNIO sources', () => {
    const url =
        'https://www.ldnio.com/product/sc10610.html';

    assert.equal(trustedSource('LDNIO', url), url);
});

test('LDNIO source cannot verify another brand', () => {
    assert.equal(
        trustedSource(
            'Yesido',
            'https://www.ldnio.com/product/sc10610.html'
        ),
        null
    );
});
