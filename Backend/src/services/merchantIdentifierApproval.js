'use strict';

const {
    normalizeBrand,
    normalizeCandidate
} = require('./merchantIdentifierRules');

const {
    trustedSource
} = require('./merchantIdentifierSources');

const {
    discoverCatalogueIdentifiers
} = require('./merchantIdentifierDiscovery');

function validateApprovalBatch(
    entries,
    catalogue,
    {now = Date.now()} = {}
) {
    if (
        !Array.isArray(entries) ||
        entries.length < 1 ||
        entries.length > 50 ||
        !Array.isArray(catalogue)
    ) {
        throw new Error('Invalid approval batch');
    }

    const current = new Map();
    const assignedModels = new Set();
    const selectedIds = new Set();
    const selectedModels = new Set();

    for (const row of catalogue) {
        const id = String(row.review?.variant_id || '');

        if (!id || current.has(id)) {
            throw new Error('Invalid catalogue identity');
        }

        current.set(id, row);

        const review = row.review;
        const mpn = review.verified_identifiers?.mpn;

        if (mpn && review.brand) {
            assignedModels.add(JSON.stringify([
                normalizeBrand(review.brand),
                normalizeCandidate(mpn)
            ]));
        }
    }

    const discovered = new Map(
        discoverCatalogueIdentifiers(catalogue)
            .map(row => [String(row.variantId), row])
    );

    const results = [];

    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') {
            throw new Error('Invalid approval entry');
        }

        const id = String(entry.variantId || '');
        const row = current.get(id);
        const review = row?.review;
        const candidate = discovered.get(id);

        const reject = reason => {
            results.push({
                variantId: id,
                accepted: false,
                reason
            });
        };

        if (
            !/^[1-9]\d{0,19}$/.test(id) ||
            entry.offerId !== 'sw-v-' + id
        ) {
            reject('INVALID_VARIANT_IDENTITY');
            continue;
        }

        if (selectedIds.has(id)) {
            reject('DUPLICATE_VARIANT');
            continue;
        }

        selectedIds.add(id);

        if (!review) {
            reject('VARIANT_NOT_FOUND');
            continue;
        }

        if (
            review.identifier_review_present ||
            review.verified_identifiers?.gtin ||
            review.verified_identifiers?.mpn
        ) {
            reject('EXISTING_IDENTIFIER_REVIEW');
            continue;
        }

        if (
            review.product_active !== true ||
            review.variant_active !== true
        ) {
            reject('INACTIVE_VARIANT');
            continue;
        }

        if (
            entry.productName !== review.product_name ||
            entry.variantName !== review.variant_name ||
            entry.brand !== review.brand
        ) {
            reject('CATALOGUE_CHANGED');
            continue;
        }

        if (
            candidate?.status !== 'candidate' ||
            candidate.verificationPriority !== 'high' ||
            candidate.suggestedMpn !==
                entry.proposedMpn
        ) {
            reject('CANDIDATE_CHANGED_OR_INELIGIBLE');
            continue;
        }

        const source = trustedSource(
            entry.brand,
            entry.sourceUrl
        );

        if (
            !source ||
            source !== entry.sourceUrl ||
            !/^https:\/\/www\.ldnio\.com\/product\/[a-zA-Z0-9-]+\.html$/
                .test(source)
        ) {
            reject('UNTRUSTED_MANUFACTURER_SOURCE');
            continue;
        }

        const checked = Date.parse(entry.checkedAt);

        if (
            !Number.isFinite(checked) ||
            checked > now ||
            now - checked > 30 * 86400000
        ) {
            reject('STALE_MANUFACTURER_EVIDENCE');
            continue;
        }

        if (
            typeof entry.manufacturerProductName !== 'string' ||
            !entry.manufacturerProductName.trim() ||
            entry.manufacturerProductName.length > 500 ||
            !/^[a-f0-9]{64}$/.test(
                entry.evidenceFingerprint || ''
            )
        ) {
            reject('INVALID_MANUFACTURER_EVIDENCE');
            continue;
        }

        if (
            typeof entry.proposedMpn !== 'string' ||
            !entry.proposedMpn.trim() ||
            entry.proposedMpn.length > 70
        ) {
            reject('INVALID_MPN');
            continue;
        }

        const key = JSON.stringify([
            normalizeBrand(entry.brand),
            normalizeCandidate(entry.proposedMpn)
        ]);

        if (
            assignedModels.has(key) ||
            selectedModels.has(key)
        ) {
            reject('SHARED_MANUFACTURER_MODEL');
            continue;
        }

        selectedModels.add(key);

        const evidence = [
            'Administrator-reviewed manufacturer catalogue',
            'MPN: ' + entry.proposedMpn,
            'Source: ' + source,
            'Collected: ' +
                new Date(checked).toISOString().slice(0, 10)
        ].join('. ');

        if (evidence.length > 500) {
            reject('EVIDENCE_TOO_LONG');
            continue;
        }

        results.push({
            variantId: id,
            accepted: true,
            fields: {
                gtin: null,
                mpn: entry.proposedMpn,
                evidence,
                dimensions: {}
            },
            requiresAdministratorApproval: true
        });
    }

    return {
        valid: results.every(row => row.accepted),
        accepted: results.filter(row => row.accepted).length,
        rejected: results.filter(row => !row.accepted).length,
        results
    };
}

module.exports = {validateApprovalBatch};
