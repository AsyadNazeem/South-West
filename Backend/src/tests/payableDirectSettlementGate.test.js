'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    payableDirectSettlementEnabled,
    payableDirectSettlementEligible,
    classifyDirectPaymentCandidate
} = require('../config/payableDirectSettlementGate');

test('Direct API candidate status requires exact string 1', () => {
    assert.equal(
        classifyDirectPaymentCandidate('1'),
        'success_candidate'
    );

    for (const value of [
        1, '2', '9001', '', null, undefined,
        'SUCCESS', '01', ' 1'
    ]) {
        assert.equal(
            classifyDirectPaymentCandidate(value),
            'unmapped'
        );
    }
});

test('Direct settlement cannot be activated prematurely', () => {
    assert.equal(payableDirectSettlementEnabled({}), false);

    assert.equal(payableDirectSettlementEnabled({
        APP_ENV: 'staging',
        PAYABLE_TRANSPORT: 'direct_api',
        PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true',
        PAYABLE_STAGING_DIRECT_API_ENABLED: 'true'
    }), false);
});

test('Direct settlement eligibility rejects incomplete configuration', () => {
    assert.equal(payableDirectSettlementEligible({}), false);

    assert.equal(payableDirectSettlementEligible({
        APP_ENV: 'production',
        PAYABLE_LIVE_ENABLED: 'true'
    }), false);
});
