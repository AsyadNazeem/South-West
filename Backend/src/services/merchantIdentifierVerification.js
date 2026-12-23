'use strict';

const {createHash} = require('node:crypto');

const {
    normalizeBrand,
    normalizeCandidate
} = require('./merchantIdentifierRules');

const {
    SOURCE_REGISTRY,
    trustedSource
} = require('./merchantIdentifierSources');

function matchManufacturerEvidence(
    candidate,
    records,
    {
        registry = SOURCE_REGISTRY,
        now = Date.now()
    } = {}
) {
    const result = {
        offerId: candidate.offerId,
        variantId: candidate.variantId,
        brand: candidate.brand,
        productName: candidate.productName,
        variantName: candidate.variantName,
        suggestedMpn: candidate.suggestedMpn,
        status: 'manual_review',
        reason: null,
        evidence: [],
        automaticallyVerified: false,
        requiresApproval: true
    };

    if (
        candidate.status !== 'candidate' ||
        !candidate.suggestedMpn ||
        candidate.verificationPriority === 'excluded'
    ) {
        result.reason = 'CANDIDATE_NOT_ELIGIBLE';
        return result;
    }

    if (candidate.verificationPriority === 'deferred') {
        result.reason = 'OTHER_ELIGIBILITY_BLOCKERS';
        return result;
    }

    if (!Array.isArray(records)) {
        throw new TypeError('Expected manufacturer records');
    }

    const brand = normalizeBrand(candidate.brand);
    const model = normalizeCandidate(candidate.suggestedMpn);

    const matches = [];

    for (const record of records) {
        if (!record || typeof record !== 'object') continue;

        if (normalizeBrand(record.brand) !== brand) continue;

        if (normalizeCandidate(record.mpn) !== model) continue;

        const url = trustedSource(
            brand,
            record.sourceUrl,
            registry
        );

        if (!url) continue;

        if (
            typeof record.mpn !== 'string' ||
            !record.mpn.trim() ||
            record.mpn.length > 70
        ) {
            continue;
        }

        if (
            typeof record.productName !== 'string' ||
            !record.productName.trim()
        ) {
            continue;
        }

        const checked = Date.parse(record.checkedAt);

        if (
            !Number.isFinite(checked) ||
            checked > now ||
            now - checked > 30 * 86400000
        ) {
            continue;
        }

        matches.push({
            sourceUrl: url,
            brand: record.brand,
            mpn: record.mpn,
            manufacturerProductName: record.productName,
            checkedAt: new Date(checked).toISOString()
        });
    }

    const unique = new Map();

    for (const match of matches) {
        const key = JSON.stringify(match);
        unique.set(key, match);
    }

    result.evidence = [...unique.values()];

    if (!result.evidence.length) {
        result.reason = 'NO_TRUSTED_MODEL_MATCH';
        return result;
    }

    const names = new Set(
        result.evidence.map(e =>
            normalizeCandidate(e.manufacturerProductName)
        )
    );

    if (names.size > 1) {
        result.reason = 'CONFLICTING_MANUFACTURER_RECORDS';
        return result;
    }

    // A model match is not proof of an exact retail variant.
    // Human approval remains mandatory.

    result.status = 'evidence_candidate';
    result.reason = 'MANUFACTURER_MODEL_MATCH_REVIEW_REQUIRED';

    result.evidenceFingerprint = createHash('sha256')
        .update(JSON.stringify({
            offerId: result.offerId,
            variantId: result.variantId,
            brand: result.brand,
            productName: result.productName,
            variantName: result.variantName,
            suggestedMpn: result.suggestedMpn,
            evidence: result.evidence
        }))
        .digest('hex');

    return result;
}

function verifyCatalogueIdentifiers(
    candidates,
    records,
    options = {}
) {
    if (!Array.isArray(candidates)) {
        throw new TypeError('Expected identifier candidates');
    }

    return candidates.map(candidate =>
        matchManufacturerEvidence(candidate, records, options)
    );
}

module.exports = {
    matchManufacturerEvidence,
    verifyCatalogueIdentifiers
};
