'use strict';

const {
    requiresStagingProtection
} = require('./stagingEnvironment');

const { payableTransport } = require('./payableTransport');

function payableSandboxEnabled(env = process.env) {
    if (requiresStagingProtection(env)) {
        const { payableStagingSdkEnabled, payableStagingDirectApiEnabled } = require('./payableStagingSdkGate');
        return payableStagingSdkEnabled(env) || payableStagingDirectApiEnabled(env);
    }

    const localCheckoutRequested = (
        env.NODE_ENV === 'development' &&
        env.PAYABLE_ENABLED === 'true' &&
        env.PAYABLE_APPLICATION_ENABLED === 'true' &&
        payableTransport(env) === 'jsdk' &&
        env.PAYABLE_ENVIRONMENT === 'sandbox' &&
        env.PAYABLE_LIVE_ENABLED === 'false' &&
        ['127.0.0.1', 'localhost'].includes(env.DB_HOST) &&
        Number(env.DB_PORT || 3306) === 3306 &&
        env.DB_NAME === 'south_west' &&
        env.PAYABLE_SANDBOX_CHECKOUT_ENABLED === 'true'
    );
    if (!localCheckoutRequested) return false;

    try {
        return env.SANDBOX_DISABLE_EMAILS === 'true' &&
            require('./payableConfig').readPayableSdkConfig(env).enabled;
    } catch {
        return false;
    }
}

module.exports = { payableSandboxEnabled };
