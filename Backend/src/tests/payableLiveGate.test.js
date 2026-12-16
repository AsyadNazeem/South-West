'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    payableLiveCheckoutEnabled,
    payableLiveSettlementEnabled
} = require('../config/payableLiveGate');

test('live checkout and settlement remain disabled', () => {
    for (const env of [
        {},
        {
            NODE_ENV: 'production',
            PAYABLE_ENABLED: 'true',
            PAYABLE_APPLICATION_ENABLED: 'true',
            PAYABLE_ENVIRONMENT: 'live',
            PAYABLE_LIVE_ENABLED: 'true',
            PAYABLE_TRANSPORT: 'direct_api'
        },
        {
            APP_ENV: 'staging',
            PAYABLE_LIVE_ENABLED: 'true'
        }
    ]) {
        assert.equal(payableLiveCheckoutEnabled(env), false);
        assert.equal(payableLiveSettlementEnabled(env), false);
    }
});
