'use strict';

const { productionDatabaseConfigured } = require('./payableLiveDatabaseIdentity');

// Standard JSDK is a separate, explicit production transport opt-in.
function payableLiveSdkConfigured(env = process.env) {
    return productionDatabaseConfigured(env) &&
        env.PAYABLE_ENVIRONMENT === 'live' &&
        env.PAYABLE_LIVE_ENABLED === 'true' &&
        env.PAYABLE_LIVE_JSDK_ENABLED === 'true' &&
        env.PAYABLE_TRANSPORT === 'jsdk' &&
        env.PAYABLE_SDK_ENABLED === 'true';
}

function payableLiveSettlementEnabled(env = process.env) {
    if (!productionDatabaseConfigured(env) ||
        env.PAYABLE_ENABLED !== 'true' ||
        env.PAYABLE_APPLICATION_ENABLED !== 'true' ||
        env.PAYABLE_ENVIRONMENT !== 'live' ||
        env.PAYABLE_LIVE_ENABLED !== 'true' ||
        env.PAYABLE_LIVE_SETTLEMENT_ENABLED !== 'true' ||
        !((env.PAYABLE_TRANSPORT === 'direct_api' &&
            env.PAYABLE_LIVE_JSDK_ENABLED !== 'true') ||
            payableLiveSdkConfigured(env)) ||
        env.SANDBOX_DISABLE_EMAILS === 'true' ||
        env.GATEWAY_DISPOSABLE_TEST_RUNNER === 'true' ||
        ['PAYABLE_SANDBOX_SETTLEMENT_ENABLED', 'PAYABLE_STAGING_DIRECT_SETTLEMENT_ENABLED',
            'PAYABLE_STAGING_DIRECT_API_ENABLED', 'PAYABLE_STAGING_SDK_ENABLED',
            'PAYABLE_SANDBOX_CHECKOUT_ENABLED'].some(name => env[name] === 'true')) {
        return false;
    }

    try {
        const config = require('./payableConfig').readGatewayPaymentConfig(env);
        return config.enabled === true && config.environment === 'live';
    } catch {
        return false;
    }
}

function payableLiveOutboxEnabled(env = process.env) {
    if (!payableLiveSettlementEnabled(env) ||
        env.PAYABLE_LIVE_OUTBOX_ENABLED !== 'true' ||
        require('./sandboxEmailGate').sandboxEmailsDisabled(env)) return false;
    const provider = String(env.EMAIL_PROVIDER || 'smtp').trim().toLowerCase();
    const configured = value => typeof value === 'string' && value.trim().length > 0;
    if (provider === 'brevo') {
        return configured(env.BREVO_SMTP_LOGIN) && configured(env.BREVO_SMTP_KEY);
    }
    return provider === 'smtp' && configured(env.SMTP_HOST) &&
        configured(env.SMTP_USER_ORDERS || env.SMTP_USER) &&
        configured(env.SMTP_PASS_ORDERS || env.SMTP_PASS) &&
        [465, 587, 25, 2525].includes(Number(env.SMTP_PORT || 587)) &&
        (env.SMTP_SECURE === 'true' || Number(env.SMTP_PORT || 587) !== 465);
}

function payableLiveCheckoutEnabled(env = process.env) {
    // Checkout can be stopped independently of existing callbacks and status reads.
    if (!payableLiveOutboxEnabled(env) ||
        env.PAYABLE_LIVE_CHECKOUT_ENABLED !== 'true') return false;

    try {
        require('../services/gatewaySessionCrypto').readKey(env);
        return true;
    } catch {
        return false;
    }
}

module.exports = {
    payableLiveSdkConfigured,
    payableLiveCheckoutEnabled,
    payableLiveSettlementEnabled,
    payableLiveOutboxEnabled
};
