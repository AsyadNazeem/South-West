'use strict';

const {
    payableStagingSdkEnabled
} = require('./payableStagingSdkGate');

function payableStagingAdminReadOnlyEnabled(env = process.env) {
    return (
        env.PAYABLE_STAGING_ADMIN_READONLY_ENABLED === 'true' &&
        payableStagingSdkEnabled(env)
    );
}

module.exports = { payableStagingAdminReadOnlyEnabled };
