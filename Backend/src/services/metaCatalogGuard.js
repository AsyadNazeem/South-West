'use strict';

function resolveMinimumEligible(env = process.env) {
    const configured =
        env.META_CATALOG_MINIMUM_ELIGIBLE;

    if (configured === undefined) {
        if (env.NODE_ENV === 'production') {
            throw new Error(
                'Minimum production catalog size not configured'
            );
        }

        return 1;
    }

    if (!/^[1-9][0-9]*$/.test(configured)) {
        throw new Error(
            'Invalid minimum catalog size configuration'
        );
    }

    const minimum = Number(configured);

    if (!Number.isSafeInteger(minimum)) {
        throw new Error(
            'Invalid minimum catalog size configuration'
        );
    }

    return minimum;
}

function validateMetaCatalog(
    rows,
    minimumCoverage = 0.95,
    minimumEligible = resolveMinimumEligible()
) {
    if (!Array.isArray(rows) || !rows.length) {
        throw new Error('Empty catalog snapshot');
    }

    if (
        !Number.isFinite(minimumCoverage) ||
        minimumCoverage <= 0 ||
        minimumCoverage > 1
    ) {
        throw new Error('Invalid catalog coverage threshold');
    }

    const activeRows = rows.filter(row =>
        !row.reasons.includes('INACTIVE_PRODUCT') &&
        !row.reasons.includes('INACTIVE_VARIANT')
    );

    const eligible = activeRows.filter(
        row => row.product
    ).length;

    if (!activeRows.length || !eligible) {
        throw new Error('No eligible active catalog products');
    }

    if (
        !Number.isSafeInteger(minimumEligible) ||
        minimumEligible < 1
    ) {
        throw new Error(
            'Invalid minimum catalog size'
        );
    }

    if (eligible < minimumEligible) {
        throw new Error(
            'Catalog below minimum eligible product count'
        );
    }

    const coverage = eligible / activeRows.length;

    if (coverage < minimumCoverage) {
        throw new Error('Insufficient catalog coverage');
    }

    return {
        active: activeRows.length,
        eligible,
        excluded: activeRows.length - eligible,
        coverage
    };
}

module.exports = {
    validateMetaCatalog,
    resolveMinimumEligible
};
