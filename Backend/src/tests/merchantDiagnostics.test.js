'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    classifyProduct,
    summarizeDiagnostics
} = require('../services/merchantDiagnostics');

function product(destination = {}, issues = []) {
    return {
        offerId: 'sw-v-1',
        productStatus: {
            destinationStatuses: [{
                reportingContext: 'FREE_LISTINGS',
                ...destination
            }],
            itemLevelIssues: issues
        }
    };
}

test('approved Sri Lankan free listing', () => {
    assert.equal(classifyProduct(product({
        approvedCountries: ['LK']
    })).approvalStatus, 'approved');
});

test('pending image crawl is not a disapproval', () => {
    const row = classifyProduct(product({
        pendingCountries: ['LK']
    }, [{
        code: 'image_link_pending_crawl',
        severity: 'DISAPPROVED',
        resolution: 'pending_processing',
        reportingContext: 'FREE_LISTINGS',
        applicableCountries: ['LK']
    }]));

    assert.equal(row.approvalStatus, 'pending');
    assert.equal(row.actionable, false);
    assert.equal(row.issues.length, 1);
});

test('actual destination disapproval', () => {
    assert.equal(classifyProduct(product({
        disapprovedCountries: ['LK']
    })).approvalStatus, 'disapproved');
});

test('merchant action required', () => {
    const row = classifyProduct(product({
        disapprovedCountries: ['LK']
    }, [{
        code: 'invalid_image',
        severity: 'DISAPPROVED',
        resolution: 'merchant_action',
        reportingContext: 'FREE_LISTINGS',
        applicableCountries: ['LK']
    }]));

    assert.equal(row.actionable, true);
});

test('other countries do not establish LK approval', () => {
    assert.equal(classifyProduct(product({
        approvedCountries: ['US']
    })).approvalStatus, 'unknown');
});

test('other destinations do not establish approval', () => {
    assert.equal(classifyProduct(product({
        reportingContext: 'SHOPPING_ADS',
        approvedCountries: ['LK']
    })).approvalStatus, 'unknown');
});

test('missing status remains unknown', () => {
    assert.equal(classifyProduct({
        offerId: 'sw-v-1'
    }).approvalStatus, 'unknown');
});

test('conflicting destination statuses remain unknown', () => {
    assert.equal(classifyProduct(product({
        approvedCountries: ['LK'],
        disapprovedCountries: ['LK']
    })).approvalStatus, 'unknown');
});

test('approved product can have a warning', () => {
    const row = classifyProduct(product({
        approvedCountries: ['LK']
    }, [{
        code: 'missing_gtin',
        severity: 'DEMOTED',
        reportingContext: 'FREE_LISTINGS',
        applicableCountries: ['LK']
    }]));

    assert.equal(row.approvalStatus, 'approved');
    assert.equal(row.hasWarnings, true);
});

test('issues from unrelated countries are excluded', () => {
    const row = classifyProduct(product({}, [{
        severity: 'DISAPPROVED',
        resolution: 'merchant_action',
        reportingContext: 'FREE_LISTINGS',
        applicableCountries: ['US']
    }]));

    assert.equal(row.issues.length, 0);
    assert.equal(row.actionable, false);
});

test('summary counts approval states independently', () => {
    const rows = [
        product({approvedCountries: ['LK']}),
        {...product({pendingCountries: ['LK']}),
            offerId: 'sw-v-2'},
        {...product({disapprovedCountries: ['LK']}),
            offerId: 'sw-v-3'},
        {offerId: 'sw-v-4'}
    ];

    assert.deepEqual(summarizeDiagnostics(rows), {
        total: 4,
        approved: 1,
        pending: 1,
        disapproved: 1,
        unknown: 1,
        warnings: 0,
        actionable: 0,
        issues: 0
    });
});

test('duplicate offer identities are rejected', () => {
    assert.throws(() =>
        summarizeDiagnostics([product(), product()])
    );
});
