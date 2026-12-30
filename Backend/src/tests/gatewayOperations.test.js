'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseFilters, integrationStatus } = require('../services/gatewayOperationsService');

test('date windows are inclusive in Colombo and bounded, including across UTC midnight', () => {
    const now = new Date('2026-12-14T20:00:00Z');
    const result = parseFilters({}, now);
    assert.equal(result.start, '2026-11-16');
    assert.equal(result.until, '2026-12-16');
    assert.equal(result.limit, 25);
    assert.equal(parseFilters({ mode: 'backlog', age: 'over_90_days' }, now).age, 'over_90_days');
    assert.equal(result.direction, 'DESC');
    assert.equal(parseFilters({ mode: 'backlog' }, now).direction, 'ASC');
    assert.equal(parseFilters({ mode: 'backlog', sort: 'newest' }, now).direction, 'DESC');
    assert.equal(parseFilters({ page: '3', limit: '10', sort: 'oldest' }, now).offset, 20);
    for (const filter of [
        { from: '2026-02-31' }, { from: '2026-01-01', to: '2026-12-31' }, { limit: '80' },
        { page: '250', limit: '50' }, { sort: 'ASC ;' }, { reference: 'abc%foo' }, { page: ['1', '2'] },
        { unknown: '1' }, { customer: 'real' }, { notification: 'unrecognized' },
        { mode: 'all' }, { mode: 'backlog', from: '2026-12-01' }, { age: 'future' },
        { inactivity: 'abandoned' }, { environment: 'live' }, { reservationState: 'released_by_timeout' }
    ]) assert.throws(() => parseFilters(filter, now), error => error.code === 'INVALID_FILTER');
});

test('integration status exposes credential presence and stripped callback origins only', () => {
    const status = integrationStatus({
        NODE_ENV: 'development', PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_SDK_ENABLED: 'true',
        PAYABLE_MERCHANT_KEY: 'PRIVATE-KEY', PAYABLE_MERCHANT_TOKEN: 'PRIVATE-SECRET',
        PAYABLE_BUSINESS_KEY: 'INCOMPLETE-PAIR', PAYABLE_RETURN_URL: 'https://callbacks.invalid/path/private?token=secret',
        PAYABLE_WEBHOOK_URL: 'https://credential:secret@callbacks.invalid/webhook'
    });
    assert.equal(status.transport, 'jsdk');
    assert.equal(status.merchantCredentialsPresent, true);
    assert.equal(status.businessCredentialsPresent, false);
    assert.equal(status.returnOrigin, 'https://callbacks.invalid');
    assert.equal(status.webhookOrigin, null);
    assert.equal(status.authoritativeInquiryAvailable, false);
    assert.equal(status.externalTransportRegistered, false);
    assert.doesNotMatch(JSON.stringify(status), /PRIVATE|secret|INCOMPLETE|\/path/);
});
