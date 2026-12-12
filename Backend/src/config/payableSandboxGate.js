'use strict';

const {
    requiresStagingProtection
} = require('./stagingEnvironment');

function payableSandboxEnabled(env = process.env) {
    if (requiresStagingProtection(env)) {
        return require('./payableStagingSdkGate')
            .payableStagingSdkEnabled(env);
    }

    return (
        env.NODE_ENV === 'development' &&
        env.PAYABLE_ENABLED === 'true' &&
        env.PAYABLE_APPLICATION_ENABLED === 'true' &&
        env.PAYABLE_SDK_ENABLED === 'true' &&
        env.PAYABLE_ENVIRONMENT === 'sandbox' &&
        env.PAYABLE_LIVE_ENABLED !== 'true' &&
        ['127.0.0.1', 'localhost'].includes(env.DB_HOST) &&
        Number(env.DB_PORT || 3306) === 3306 &&
        env.DB_NAME === 'south_west' &&
        env.PAYABLE_SANDBOX_CHECKOUT_ENABLED === 'true'
    );
}

module.exports = { payableSandboxEnabled };
