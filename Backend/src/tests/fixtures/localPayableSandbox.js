'use strict';

const origin = 'https://payable-fixture.example.invalid';

module.exports = Object.freeze({
    PAYABLE_LIVE_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true',
    PAYABLE_BASE_URL: 'https://sandboxipgpayment.payable.lk',
    PAYABLE_CURRENCY: 'LKR',
    PAYABLE_MERCHANT_KEY: 'fixture-merchant',
    PAYABLE_MERCHANT_TOKEN: 'fixture-token',
    PAYABLE_BUSINESS_KEY: 'fixture-business',
    PAYABLE_BUSINESS_TOKEN: 'fixture-business-token',
    PAYABLE_ORIGIN_DOMAIN: origin,
    PAYABLE_SANDBOX_CALLBACK_ORIGIN: origin,
    PAYABLE_RETURN_URL: origin + '/payment-result',
    PAYABLE_WEBHOOK_URL: origin + '/api/gateway/webhooks/payment',
    PAYABLE_REFUND_WEBHOOK_URL: origin + '/api/gateway/webhooks/refund',
    PAYABLE_LOGO_URL: origin + '/logo.png'
});
