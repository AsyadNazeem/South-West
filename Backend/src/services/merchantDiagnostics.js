'use strict';

const CONTEXT = 'FREE_LISTINGS';
const COUNTRY = 'LK';

function text(value, limit = 500) {
    return typeof value === 'string'
        ? value.trim().slice(0, limit)
        : '';
}

function contains(values, value) {
    return Array.isArray(values) &&
        values.includes(value);
}

function classifyProduct(product) {
    const status = product?.productStatus || {};

    const destinations = Array.isArray(
        status.destinationStatuses
    ) ? status.destinationStatuses : [];

    const matching = destinations.filter(
        row => row?.reportingContext === CONTEXT
    );

    const approved = matching.some(row =>
        contains(row.approvedCountries, COUNTRY)
    );

    const pending = matching.some(row =>
        contains(row.pendingCountries, COUNTRY)
    );

    const disapproved = matching.some(row =>
        contains(row.disapprovedCountries, COUNTRY)
    );

    const states = [
        approved,
        pending,
        disapproved
    ].filter(Boolean).length;

    let approvalStatus = 'unknown';

    if (states === 1) {
        approvalStatus = disapproved
            ? 'disapproved'
            : pending
                ? 'pending'
                : 'approved';
    }

    const rawIssues = Array.isArray(
        status.itemLevelIssues
    ) ? status.itemLevelIssues : [];

    const issues = rawIssues.filter(issue =>
        issue?.reportingContext === CONTEXT &&
        contains(issue.applicableCountries, COUNTRY)
    ).map(issue => ({
        code: text(issue.code, 120),
        severity: text(issue.severity, 50),
        resolution: text(issue.resolution, 80),
        attribute: text(issue.attribute, 100),
        description: text(issue.description),
        detail: text(issue.detail, 1000)
    }));

    const actionable = issues.some(issue =>
        issue.resolution === 'merchant_action'
    );

    const hasWarnings = issues.some(issue =>
        issue.severity === 'DEMOTED' ||
        issue.severity === 'WARNING'
    );

    return {
        offerId: product.offerId,
        approvalStatus,
        actionable,
        hasWarnings,
        issues,
        googleUpdatedAt:
            text(status.lastUpdateDate, 80) || null
    };
}

function summarizeDiagnostics(products) {
    const summary = {
        total: 0,
        approved: 0,
        pending: 0,
        disapproved: 0,
        unknown: 0,
        warnings: 0,
        actionable: 0,
        issues: 0
    };

    const seen = new Set();

    for (const product of products) {
        if (!/^sw-v-[1-9]\d{0,19}$/.test(
            product.offerId
        ) || seen.has(product.offerId)) {
            throw new Error(
                'MERCHANT_INVALID_DIAGNOSTIC_IDENTITY'
            );
        }

        seen.add(product.offerId);

        const row = classifyProduct(product);

        summary.total++;
        summary[row.approvalStatus]++;
        summary.issues += row.issues.length;

        if (row.hasWarnings) summary.warnings++;
        if (row.actionable) summary.actionable++;
    }

    return summary;
}

module.exports = {
    classifyProduct,
    summarizeDiagnostics
};
