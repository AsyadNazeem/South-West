'use strict';

function liveEnv(changes = {}) {
    return {
        NODE_ENV: 'production', APP_ENV: 'production',
        DB_HOST: 'localhost', DB_PORT: '3306', DB_NAME: 'southwes_prod', DB_USER: 'southwes_app',
        PAYABLE_ENABLED: 'true', PAYABLE_APPLICATION_ENABLED: 'true',
        PAYABLE_ENVIRONMENT: 'live', PAYABLE_LIVE_ENABLED: 'true',
        PAYABLE_TRANSPORT: 'direct_api', PAYABLE_SDK_ENABLED: 'false',
        PAYABLE_LIVE_SETTLEMENT_ENABLED: 'true', PAYABLE_LIVE_CHECKOUT_ENABLED: 'true',
        PAYABLE_LIVE_OUTBOX_ENABLED: 'true',
        PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk',
        PAYABLE_CURRENCY: 'LKR', PAYABLE_ORIGIN_DOMAIN: 'https://southwest.lk',
        PAYABLE_RETURN_URL: 'https://southwest.lk/payment-result',
        PAYABLE_WEBHOOK_URL: 'https://api.southwest.lk/api/gateway/webhooks/payment',
        PAYABLE_LOGO_URL: 'https://southwest.lk/SWLogo.png',
        PAYABLE_MERCHANT_KEY: 'fixture-merchant',
        PAYABLE_MERCHANT_TOKEN: 'fixture-token',
        PAYABLE_BUSINESS_KEY: 'fixture-business',
        PAYABLE_BUSINESS_TOKEN: 'fixture-business-token',
        PAYABLE_SESSION_ENCRYPTION_KEY: 'ab'.repeat(32),
        SMTP_HOST: 'smtp.example.invalid', SMTP_PORT: '587',
        SMTP_USER_ORDERS: 'fixture-user', SMTP_PASS_ORDERS: 'fixture-password',
        ...changes
    };
}

const identity = Object.freeze({
    database_name: 'southwes_prod',
    authenticated_user: 'southwes_app@localhost',
    server_port: 3306,
    isolated: 0
});

function liveSdkEnv(changes = {}) {
    return liveEnv({
        PAYABLE_TRANSPORT: 'jsdk',
        PAYABLE_SDK_ENABLED: 'true',
        PAYABLE_LIVE_JSDK_ENABLED: 'true',
        PAYABLE_BUSINESS_KEY: undefined,
        PAYABLE_BUSINESS_TOKEN: undefined,
        ...changes
    });
}

module.exports = { liveEnv, liveSdkEnv, identity };
