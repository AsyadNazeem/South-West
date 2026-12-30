'use strict';

const {
    requiresStagingProtection
} = require('./stagingEnvironment');

function sandboxEmailsDisabled(
    env = process.env,
    backendRoot
) {
    // Permanent staging must never deliver real emails.
    // Suppression is independent of payment activation.
    if (requiresStagingProtection(env, backendRoot)) {
        return true;
    }

    // Preserve the existing local sandbox behaviour.
    return (
        env.NODE_ENV === 'development' &&
        env.PAYABLE_ENVIRONMENT === 'sandbox' &&
        env.SANDBOX_DISABLE_EMAILS === 'true' &&
        ['127.0.0.1', 'localhost'].includes(env.DB_HOST) &&
        env.DB_NAME === 'south_west'
    );
}

module.exports = { sandboxEmailsDisabled };
