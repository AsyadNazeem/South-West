'use strict';

const {
    payableSandboxEnabled
} = require('./payableSandboxGate');

const {
    sandboxEmailsDisabled
} = require('./sandboxEmailGate');

function payableSandboxSettlementEnabled(
    env = process.env
) {
    return (
        payableSandboxEnabled(env) &&
        sandboxEmailsDisabled(env) &&
        env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED === 'true'
    );
}

module.exports = {
    payableSandboxSettlementEnabled
};
