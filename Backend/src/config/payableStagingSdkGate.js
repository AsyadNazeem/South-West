'use strict';

const {
    hasStagingDatabaseConfiguration,
    STAGING_RUNTIME
} = require('./stagingEnvironment');

const { payableTransport } = require('./payableTransport');

function stagingPayableSandboxBase(env) {
    return (
        hasStagingDatabaseConfiguration(env) &&
        env.DB_HOST === 'localhost' &&
        env.DB_PORT === '3306' &&
        env.PAYABLE_ENABLED === 'true' &&
        env.PAYABLE_APPLICATION_ENABLED === 'true' &&
        env.PAYABLE_SANDBOX_CHECKOUT_ENABLED === 'true' &&
        env.PAYABLE_ENVIRONMENT === 'sandbox' &&
        env.PAYABLE_LIVE_ENABLED === 'false' &&
        env.SANDBOX_DISABLE_EMAILS === 'true' &&
        env.PAYABLE_ADMIN_ENABLED === 'false' &&
        env.PAYABLE_TEST_ACTUAL_SETTLEMENT === 'false' &&
        env.LOCAL_CARD_PREVIEW === 'false' &&
        env.CUSTOMER_APP_URL === STAGING_RUNTIME.customerOrigin &&
        env.PUBLIC_API_URL === STAGING_RUNTIME.apiOrigin &&
        env.PAYABLE_ORIGIN_DOMAIN === STAGING_RUNTIME.customerOrigin &&
        env.PAYABLE_RETURN_URL ===
            STAGING_RUNTIME.customerOrigin + '/payment-result' &&
        env.PAYABLE_WEBHOOK_URL ===
            STAGING_RUNTIME.apiOrigin + '/api/gateway/webhooks/payment' &&
        env.PAYABLE_BASE_URL === 'https://sandboxipgpayment.payable.lk' &&
        env.PAYABLE_CURRENCY === 'LKR' &&
        env.PAYABLE_SANDBOX_CALLBACK_ORIGIN === STAGING_RUNTIME.customerOrigin &&
        env.PAYABLE_LOGO_URL === STAGING_RUNTIME.customerOrigin + '/SWLogo.png' &&
        (!env.PAYABLE_CANCEL_URL || env.PAYABLE_CANCEL_URL === env.PAYABLE_RETURN_URL) &&
        !env.PAYABLE_REFUND_WEBHOOK_URL &&
        ['true', 'false'].includes(env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED) &&
        [env.PAYABLE_MERCHANT_KEY, env.PAYABLE_MERCHANT_TOKEN].every(value =>
            typeof value === 'string' && value.length > 0 && value.trim() === value &&
            !/[\x00-\x1f\x7f]/.test(value)) &&
        !env.PAYABLE_MERCHANT_KEY.includes('|')
    );
}

function payableStagingSdkEnabled(env = process.env) {
    return payableTransport(env) === 'jsdk' &&
        env.PAYABLE_STAGING_SDK_ENABLED === 'true' && env.PAYABLE_STAGING_DIRECT_API_ENABLED !== 'true' &&
        !env.PAYABLE_BUSINESS_KEY && !env.PAYABLE_BUSINESS_TOKEN && stagingPayableSandboxBase(env);
}

function payableStagingDirectApiEnabled(env = process.env) {
    return env.PAYABLE_TRANSPORT === 'direct_api' && payableTransport(env) === 'direct_api' &&
        env.PAYABLE_STAGING_DIRECT_API_ENABLED === 'true' && env.PAYABLE_STAGING_SDK_ENABLED === 'false' &&
        env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED === 'false' && stagingPayableSandboxBase(env) &&
        [env.PAYABLE_BUSINESS_KEY, env.PAYABLE_BUSINESS_TOKEN].every(value =>
            typeof value === 'string' && value.length > 0 && value.trim() === value &&
            !/[\x00-\x1f\x7f]/.test(value)) && !env.PAYABLE_BUSINESS_KEY.includes(':');
}

module.exports = { payableStagingSdkEnabled, payableStagingDirectApiEnabled };
