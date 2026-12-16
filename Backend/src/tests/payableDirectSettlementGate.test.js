'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    payableDirectSettlementEnabled,
    payableDirectSettlementEligible,
    classifyDirectPaymentCandidate
} = require('../config/payableDirectSettlementGate');

test('Direct API candidate status requires exact string 1', () => {
    assert.equal(
        classifyDirectPaymentCandidate('1'),
        'success_candidate'
    );

    for (const value of [
        1, '2', '9001', '', null, undefined,
        'SUCCESS', '01', ' 1'
    ]) {
        assert.equal(
            classifyDirectPaymentCandidate(value),
            'unmapped'
        );
    }
});

test('Direct settlement cannot be activated prematurely', () => {
    assert.equal(payableDirectSettlementEnabled({}), false);

    assert.equal(payableDirectSettlementEnabled({
        APP_ENV: 'staging',
        PAYABLE_TRANSPORT: 'direct_api',
        PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true',
        PAYABLE_STAGING_DIRECT_API_ENABLED: 'true'
    }), false);
});

test('Direct settlement eligibility rejects incomplete configuration', () => {
    assert.equal(payableDirectSettlementEligible({}), false);

    assert.equal(payableDirectSettlementEligible({
        APP_ENV: 'production',
        PAYABLE_LIVE_ENABLED: 'true'
    }), false);
});


const authorizedDirectEnv = Object.freeze({
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',

    PAYABLE_TRANSPORT: 'direct_api',
    PAYABLE_ENABLED: 'true',
    PAYABLE_APPLICATION_ENABLED: 'true',
    PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_LIVE_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true',
    PAYABLE_ADMIN_ENABLED: 'false',

    PAYABLE_STAGING_DIRECT_API_ENABLED: 'true',
    PAYABLE_STAGING_DIRECT_SETTLEMENT_ENABLED: 'true',
    PAYABLE_STAGING_SDK_ENABLED: 'false',
    PAYABLE_SDK_ENABLED: 'false',
    PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false',
    PAYABLE_TEST_ACTUAL_SETTLEMENT: 'false',
    PAYABLE_TEST_DIRECT_SETTLEMENT: 'false',
    LOCAL_CARD_PREVIEW: 'false',

    CUSTOMER_APP_URL: 'https://staging.southwest.lk',
    PUBLIC_API_URL: 'https://api-staging.southwest.lk',
    PAYABLE_ORIGIN_DOMAIN: 'https://staging.southwest.lk',
    PAYABLE_RETURN_URL: 'https://staging.southwest.lk/payment-result',
    PAYABLE_WEBHOOK_URL: 'https://api-staging.southwest.lk/api/gateway/webhooks/payment',
    PAYABLE_BASE_URL: 'https://sandboxipgpayment.payable.lk',
    PAYABLE_CURRENCY: 'LKR',
    PAYABLE_SANDBOX_CALLBACK_ORIGIN: 'https://staging.southwest.lk',
    PAYABLE_LOGO_URL: 'https://staging.southwest.lk/SWLogo.png',

    PAYABLE_MERCHANT_KEY: 'fixture-merchant-key',
    PAYABLE_MERCHANT_TOKEN: 'fixture-merchant-token',
    PAYABLE_BUSINESS_KEY: 'fixture-business-key',
    PAYABLE_BUSINESS_TOKEN: 'fixture-business-token'
});

test('Direct settlement accepts explicitly authorized staging', () => {
    assert.equal(
        payableDirectSettlementEligible(authorizedDirectEnv), true
    );
    assert.equal(
        payableDirectSettlementEnabled(authorizedDirectEnv), true
    );
});

for (const [key, value] of Object.entries({
    APP_ENV: 'production',
    NODE_ENV: 'development',
    DB_NAME: 'southwes_prod',
    DB_USER: 'southwes_app',
    DB_HOST: 'remote.example.com',
    DB_PORT: '3307',
    PAYABLE_ENVIRONMENT: 'live',
    PAYABLE_LIVE_ENABLED: 'true',
    SANDBOX_DISABLE_EMAILS: 'false',
    PAYABLE_ADMIN_ENABLED: 'true',
    PAYABLE_STAGING_DIRECT_SETTLEMENT_ENABLED: 'false',
    PAYABLE_STAGING_DIRECT_API_ENABLED: 'false',
    PAYABLE_STAGING_SDK_ENABLED: 'true',
    PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true',
    PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true',
    PAYABLE_TEST_DIRECT_SETTLEMENT: 'true',
    PAYABLE_TRANSPORT: 'jsdk',
    PAYABLE_MERCHANT_TOKEN: '',
    PAYABLE_BUSINESS_TOKEN: '',
    PAYABLE_CURRENCY: 'USD',
    PAYABLE_WEBHOOK_URL: 'https://api.southwest.lk/api/gateway/webhooks/payment'
})) {
    test(`Direct settlement rejects unsafe ${key}`, () => {
        assert.equal(payableDirectSettlementEnabled({
            ...authorizedDirectEnv,
            [key]: value
        }), false);
    });
}

test('Direct settlement is disabled without explicit activation', () => {
    const env = { ...authorizedDirectEnv };
    delete env.PAYABLE_STAGING_DIRECT_SETTLEMENT_ENABLED;
    assert.equal(payableDirectSettlementEnabled(env), false);
});
