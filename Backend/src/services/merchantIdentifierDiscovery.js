'use strict';

const {
    RULES,
    RESTRICTED_BRANDS,
    normalizeBrand,
    normalizeCandidate,
    isNoise
} = require('./merchantIdentifierRules');

function discoverIdentifier(row) {
    const review = row.review || row;
    const identifiers = review.verified_identifiers || {};
    const brand = normalizeBrand(review.brand);

    const result = {
        offerId: row.offerId || row.offer_id || null,
        variantId: review.variant_id || null,
        productName: review.product_name || '',
        variantName: review.variant_name || '',
        brand: review.brand || null,
        candidates: [],
        suggestedMpn: null,
        status: 'manual_review',
        reason: null,
        automaticallyVerified: false,
        eligibilityBlockers: [],
        verificationPriority: 'normal'
    };

    if (identifiers.gtin || identifiers.mpn ||
        review.existing_gtin || review.existing_mpn) {
        result.status = 'existing_identifier';
        result.reason = 'IDENTIFIER_ALREADY_PRESENT';
        return result;
    }

    if (
        review.product_active === false ||
        review.product_active === 0 ||
        review.variant_active === false ||
        review.variant_active === 0
    ) {
        result.reason = 'INACTIVE_CATALOGUE_ENTRY';
        result.verificationPriority = 'excluded';
        return result;
    }

    if (
        /^(?:test|testing|dummy|sample product)(?:\s+\d+)?$/i
            .test(String(review.product_name || '').trim())
    ) {
        result.reason = 'TEST_CATALOGUE_ENTRY';
        result.verificationPriority = 'excluded';
        return result;
    }

    result.eligibilityBlockers = [
        ...new Set(
            (Array.isArray(row.reasons) ? row.reasons : [])
                .map(reason => reason?.code)
                .filter(code =>
                    typeof code === 'string' &&
                    code !== 'UNVERIFIED_IDENTIFIER' &&
                    code !== 'CRAWL_VALIDATION_REQUIRED'
                )
        )
    ];

    result.verificationPriority =
        result.eligibilityBlockers.length
            ? 'deferred'
            : 'high';

    if (!brand) {
        result.reason = 'MISSING_BRAND';
        return result;
    }

    if (RESTRICTED_BRANDS.has(brand)) {
        result.reason = 'BRAND_REQUIRES_SPECIAL_VERIFICATION';
        return result;
    }

    const rules = Object.hasOwn(RULES, brand)
        ? RULES[brand]
        : null;

    if (!rules) {
        result.reason = 'NO_BRAND_RULE';
        return result;
    }

    const sources = [
        review.product_name,
        review.variant_name
    ].filter(Boolean);

    const candidates = new Set();

    for (const source of sources) {
        for (const rule of rules) {
            const regex = new RegExp(rule.source, rule.flags);

            for (const match of source.matchAll(regex)) {
                const candidate = normalizeCandidate(
                    match[1] || match[0]
                );

                if (candidate && !isNoise(candidate)) {
                    candidates.add(candidate);
                }
            }
        }
    }

    result.candidates = [...candidates];

    if (candidates.size === 1) {
        result.suggestedMpn = result.candidates[0];
        result.status = 'candidate';
        result.reason = 'SINGLE_MODEL_CANDIDATE';
    } else if (candidates.size > 1) {
        result.reason = 'MULTIPLE_MODEL_CANDIDATES';
    } else {
        result.reason = 'NO_MODEL_CANDIDATE';
    }

    return result;
}

function discoverCatalogueIdentifiers(rows) {
    if (!Array.isArray(rows)) {
        throw new TypeError('Expected catalogue rows');
    }

    const results = rows.map(discoverIdentifier);
    const groups = new Map();

    for (const row of results) {
        if (!row.suggestedMpn) continue;

        const key = [
            normalizeBrand(row.brand),
            row.suggestedMpn
        ].join(':');

        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }

    for (const group of groups.values()) {
        if (group.length < 2) continue;

        for (const row of group) {
            row.status = 'manual_review';
            row.reason = 'SHARED_MODEL_CANDIDATE';
        }
    }

    return results;
}

function summarizeDiscovery(rows) {
    const summary = {
        total: rows.length,
        existingIdentifiers: 0,
        candidates: 0,
        manualReview: 0,
        automaticallyVerified: 0,
        reasons: {}
    };

    for (const row of rows) {
        if (row.status === 'existing_identifier') {
            summary.existingIdentifiers++;
        } else if (row.status === 'candidate') {
            summary.candidates++;
        } else {
            summary.manualReview++;
        }

        if (row.reason) {
            summary.reasons[row.reason] =
                (summary.reasons[row.reason] || 0) + 1;
        }
    }

    return summary;
}

module.exports = {
    discoverIdentifier,
    discoverCatalogueIdentifiers,
    summarizeDiscovery
};
