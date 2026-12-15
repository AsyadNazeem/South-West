'use strict';

const { payableTransport } = require('./payableTransport');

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
        payableTransport(env) === 'jsdk' && payableSandboxEnabled(env) &&
        sandboxEmailsDisabled(env) &&
        env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED === 'true'
    );
}

module.exports = {
    payableSandboxSettlementEnabled
};
