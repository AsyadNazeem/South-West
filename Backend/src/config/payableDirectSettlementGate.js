'use strict';

const {
    payableStagingDirectApiEnabled
} = require('./payableStagingSdkGate');

function payableDirectSettlementEnabled(env = process.env) {
    // Genuine activation remains blocked until provider
    // success semantics have been independently confirmed.
    return false;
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
