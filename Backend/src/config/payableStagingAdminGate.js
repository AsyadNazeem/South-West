'use strict';

const {
    payableStagingSdkEnabled, payableStagingDirectApiEnabled
} = require('./payableStagingSdkGate');

function payableStagingAdminReadOnlyEnabled(env = process.env) {
    return (
        env.PAYABLE_STAGING_ADMIN_READONLY_ENABLED === 'true' &&
        (payableStagingSdkEnabled(env) || payableStagingDirectApiEnabled(env))
    );
}

module.exports = { payableStagingAdminReadOnlyEnabled };
