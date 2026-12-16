'use strict';

const {
    payableStagingDirectApiEnabled
} = require('./payableStagingSdkGate');

function payableDirectSettlementEnabled(env = process.env) {
    return payableDirectSettlementEligible(env) &&
        env.PAYABLE_STAGING_DIRECT_SETTLEMENT_ENABLED === 'true' &&
        env.PAYABLE_TEST_DIRECT_SETTLEMENT !== 'true' &&
        env.PAYABLE_TEST_ACTUAL_SETTLEMENT !== 'true';
}

function payableDirectSettlementEligible(env = process.env) {
    return payableStagingDirectApiEnabled(env) &&
        env.PAYABLE_LIVE_ENABLED === 'false' &&
        env.SANDBOX_DISABLE_EMAILS === 'true' &&
        env.PAYABLE_ADMIN_ENABLED === 'false';
}

function classifyDirectPaymentCandidate(statusCode) {
    return statusCode === '1'
        ? 'success_candidate'
        : 'unmapped';
}

module.exports = {
    payableDirectSettlementEnabled,
    payableDirectSettlementEligible,
    classifyDirectPaymentCandidate
};
