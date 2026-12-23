'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    validateApprovalBatch
} = require('../services/merchantIdentifierApproval');

const now = Date.parse('2026-12-23T12:00:00Z');

function fixture() {
    const row = {
        offerId: 'sw-v-40',
        review: {
            variant_id: 40,
            product_name: 'LDNIO SC10610 Power Socket',
            variant_name: 'Default',
            brand: 'LDNIO',
            product_active: true,
            variant_active: true,
            identifier_review_present: false,
            verified_identifiers: {}
        },
        reasons: [
            {code: 'UNVERIFIED_IDENTIFIER'}
        ]
    };

    const entry = {
        offerId: 'sw-v-40',
        variantId: 40,
        brand: 'LDNIO',
        productName: row.review.product_name,
        variantName: row.review.variant_name,
        proposedMpn: 'SC10610',
        manufacturerProductName: 'SC10610 Power Socket',
        sourceUrl:
            'https://www.ldnio.com/product/sc10610.html',
        checkedAt: '2026-12-23T08:00:00Z',
        evidenceFingerprint: 'a'.repeat(64)
    };

    return {row, entry};
}

function validate(entry, row) {
    return validateApprovalBatch(
        [entry], [row], {now}
    );
}

function rejected(result, reason) {
    assert.equal(result.valid, false);
    assert.equal(result.accepted, 0);
    assert.equal(result.results[0].reason, reason);
}

test('valid candidate requires administrator approval', () => {
    const {row, entry} = fixture();
    const result = validate(entry, row);

    assert.equal(result.valid, true);
    assert.equal(result.accepted, 1);
    assert.equal(result.results[0].fields.mpn, 'SC10610');
    assert.equal(
        result.results[0].requiresAdministratorApproval,
        true
    );
});

test('rejects existing identifier reviews', () => {
    const {row, entry} = fixture();
    row.review.identifier_review_present = true;

    rejected(
        validate(entry, row),
        'EXISTING_IDENTIFIER_REVIEW'
    );
});

test('rejects existing GTIN', () => {
    const {row, entry} = fixture();
    row.review.verified_identifiers.gtin = '12345670';

    rejected(
        validate(entry, row),
        'EXISTING_IDENTIFIER_REVIEW'
    );
});

test('rejects existing MPN', () => {
    const {row, entry} = fixture();
    row.review.verified_identifiers.mpn = 'SC10610';

    rejected(
        validate(entry, row),
        'EXISTING_IDENTIFIER_REVIEW'
    );
});

test('rejects inactive products', () => {
    const {row, entry} = fixture();
    row.review.product_active = false;

    rejected(validate(entry, row), 'INACTIVE_VARIANT');
});

test('rejects inactive variants', () => {
    const {row, entry} = fixture();
    row.review.variant_active = false;

    rejected(validate(entry, row), 'INACTIVE_VARIANT');
});

test('rejects changed product names', () => {
    const {row, entry} = fixture();
    row.review.product_name = 'Different product';

    rejected(validate(entry, row), 'CATALOGUE_CHANGED');
});

test('rejects changed variant names', () => {
    const {row, entry} = fixture();
    row.review.variant_name = 'Different variant';

    rejected(validate(entry, row), 'CATALOGUE_CHANGED');
});

test('rejects changed manufacturer models', () => {
    const {row, entry} = fixture();
    entry.proposedMpn = 'SC10610A';

    rejected(
        validate(entry, row),
        'CANDIDATE_CHANGED_OR_INELIGIBLE'
    );
});

test('rejects other eligibility blockers', () => {
    const {row, entry} = fixture();

    row.reasons.push({
        code: 'STOCK_CONFIRMATION_REQUIRED'
    });

    rejected(
        validate(entry, row),
        'CANDIDATE_CHANGED_OR_INELIGIBLE'
    );
});

test('rejects incorrect offer identity', () => {
    const {row, entry} = fixture();
    entry.offerId = 'sw-v-41';

    rejected(
        validate(entry, row),
        'INVALID_VARIANT_IDENTITY'
    );
});

test('rejects untrusted manufacturer sources', () => {
    const {row, entry} = fixture();
    entry.sourceUrl = 'https://example.org/product.html';

    rejected(
        validate(entry, row),
        'UNTRUSTED_MANUFACTURER_SOURCE'
    );
});

test('rejects non-product manufacturer URLs', () => {
    const {row, entry} = fixture();
    entry.sourceUrl = 'https://www.ldnio.com/';

    rejected(
        validate(entry, row),
        'UNTRUSTED_MANUFACTURER_SOURCE'
    );
});

test('rejects stale manufacturer evidence', () => {
    const {row, entry} = fixture();
    entry.checkedAt = '2026-10-01T00:00:00Z';

    rejected(
        validate(entry, row),
        'STALE_MANUFACTURER_EVIDENCE'
    );
});

test('rejects future manufacturer evidence', () => {
    const {row, entry} = fixture();
    entry.checkedAt = '2027-01-01T00:00:00Z';

    rejected(
        validate(entry, row),
        'STALE_MANUFACTURER_EVIDENCE'
    );
});

test('rejects malformed evidence fingerprints', () => {
    const {row, entry} = fixture();
    entry.evidenceFingerprint = 'invalid';

    rejected(
        validate(entry, row),
        'INVALID_MANUFACTURER_EVIDENCE'
    );
});

test('rejects duplicate variants within a batch', () => {
    const {row, entry} = fixture();

    const result = validateApprovalBatch(
        [entry, entry],
        [row],
        {now}
    );

    assert.equal(result.valid, false);
    assert.equal(
        result.results[1].reason,
        'DUPLICATE_VARIANT'
    );
});

test('rejects empty and oversized approval batches', () => {
    const {row, entry} = fixture();

    assert.throws(() =>
        validateApprovalBatch([], [row], {now})
    );

    assert.throws(() =>
        validateApprovalBatch(
            Array(51).fill(entry),
            [row],
            {now}
        )
    );
});

test('rejects missing catalogue variants', () => {
    const {entry} = fixture();

    rejected(
        validateApprovalBatch([entry], [], {now}),
        'VARIANT_NOT_FOUND'
    );
});

test('rejects models already assigned to another variant', () => {
    const {row, entry} = fixture();

    const existing = {
        ...row,
        offerId: 'sw-v-41',
        review: {
            ...row.review,
            variant_id: 41,
            identifier_review_present: true,
            verified_identifiers: {
                mpn: 'SC10610'
            }
        }
    };

    rejected(
        validateApprovalBatch(
            [entry],
            [row, existing],
            {now}
        ),
        'SHARED_MANUFACTURER_MODEL'
    );
});
