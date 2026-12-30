'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    assertStagingRuntimeConfiguration
} = require('../config/stagingEnvironment');

const {
    payableSandboxEnabled
} = require('../config/payableSandboxGate');

const validEnv = Object.freeze({
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    PAYABLE_LIVE_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true',
    CUSTOMER_APP_URL: 'https://staging.southwest.lk',
    CUSTOMER_FRONTEND_URL: 'https://staging.southwest.lk',
    ADMIN_APP_URL: 'https://admin-staging.southwest.lk',
    PUBLIC_SITE_URL: 'https://staging.southwest.lk',
    PUBLIC_API_URL: 'https://api-staging.southwest.lk',
    FILE_BASE_URL: 'https://api-staging.southwest.lk',
    UPLOAD_ROOT: '/home/southwes/southwest-staging-storage/uploads',
    WARRANTY_STORAGE: '/home/southwes/southwest-staging-storage/private/warranty',
    CORS_ORIGINS: 'https://staging.southwest.lk,https://admin-staging.southwest.lk',
    WARRANTY_VIDEO_ENABLED: 'false'
});

const integrationFlags = [
    'PAYABLE_ENABLED',
    'PAYABLE_APPLICATION_ENABLED',
    'PAYABLE_SDK_ENABLED',
    'PAYABLE_ADMIN_ENABLED',
    'PAYABLE_SANDBOX_CHECKOUT_ENABLED',
    'PAYABLE_SANDBOX_SETTLEMENT_ENABLED',
    'PAYABLE_TEST_ACTUAL_SETTLEMENT',
    'PAYABLE_TEST_DIRECT_SETTLEMENT',
    'LOCAL_CARD_PREVIEW',
    'MERCHANT_SYNC_ENABLED',
    'REVIEW_EMAIL_ENABLED',
    'REVIEW_EMAIL_WORKER_ENABLED'
];

for (const name of integrationFlags) {
    test('rejects enabled integration: ' + name, () => {
        assert.throws(
            () => assertStagingRuntimeConfiguration({
                ...validEnv,
                [name]: 'true'
            }),
            new RegExp('STAGING_INTEGRATION_NOT_DISABLED_' + name)
        );
    });

    test('accepts disabled integration: ' + name, () => {
        assert.equal(
            assertStagingRuntimeConfiguration({
                ...validEnv,
                [name]: 'false'
            }),
            true
        );
    });
}

const credentials = [
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GOOGLE_OAUTH_STATE_SECRET',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'PAYABLE_MERCHANT_KEY',
    'PAYABLE_MERCHANT_TOKEN',
    'PAYABLE_BUSINESS_TOKEN',
    'PAYABLE_BUSINESS_KEY',
    'SMTP_USER_ORDERS',
    'SMTP_PASS_ORDERS',
    'SMTP_USER',
    'SMTP_PASS',
    'BREVO_SMTP_LOGIN',
    'BREVO_SMTP_KEY'
];

for (const name of credentials) {
    test('rejects external credential: ' + name, () => {
        assert.throws(
            () => assertStagingRuntimeConfiguration({
                ...validEnv,
                [name]: 'dummy-test-value'
            }),
            new RegExp('STAGING_CREDENTIAL_NOT_ALLOWED_' + name)
        );
    });
}

const localSandbox = Object.freeze({
    ...require('./fixtures/localPayableSandbox'),
    NODE_ENV: 'development',
    PAYABLE_ENABLED: 'true',
    PAYABLE_APPLICATION_ENABLED: 'true',
    PAYABLE_SDK_ENABLED: 'true',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_LIVE_ENABLED: 'false',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    DB_NAME: 'south_west',
    PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true'
});

test('preserves authorized local sandbox behaviour', () => {
    assert.equal(payableSandboxEnabled(localSandbox), true);
});

test('blocks local sandbox activation with staging identity', () => {
    assert.equal(payableSandboxEnabled({
        ...localSandbox,
        APP_ENV: 'staging'
    }), false);
});

test('blocks local sandbox activation with staging database user', () => {
    assert.equal(payableSandboxEnabled({
        ...localSandbox,
        DB_USER: 'southwes_stgapp'
    }), false);
});

test('blocks Merchant requests before authentication or transport', async () => {
    const { client } = require('../services/merchantApi');

    const previous = process.env.APP_ENV;
    let authCalls = 0;
    let transportCalls = 0;

    process.env.APP_ENV = 'staging';

    try {
        const api = client({
            config: {
                account: 'accounts/test',
                source: 'accounts/test/dataSources/test',
                enabled: false,
                dryRun: true
            },
            auth: {
                async getAccessToken() {
                    authCalls++;
                    throw new Error('AUTH_MUST_NOT_RUN');
                }
            },
            transport: async () => {
                transportCalls++;
                throw new Error('TRANSPORT_MUST_NOT_RUN');
            }
        });

        await assert.rejects(
            () => api.check(),
            /STAGING_MERCHANT_REQUEST_BLOCKED/
        );

        await assert.rejects(
            () => api.issues('sw-v-1'),
            /STAGING_MERCHANT_REQUEST_BLOCKED/
        );

        assert.equal(authCalls, 0);
        assert.equal(transportCalls, 0);
    } finally {
        if (previous === undefined) {
            delete process.env.APP_ENV;
        } else {
            process.env.APP_ENV = previous;
        }
    }
});

test('provider configuration and both routers stay disabled with conflicting test flags', () => {
    const env = { ...localSandbox, DB_USER: 'southwes_stgapp', NODE_ENV: 'test', PAYABLE_ADMIN_ENABLED: 'true' };
    const { readPayableConfig } = require('../config/payableConfig');
    assert.deepEqual(readPayableConfig(env), { enabled: false });
    const routers = require('../services/gatewayRouterFactory').createGatewayRouters({
        env, testTransport() { throw Error('Unexpected transport'); }
    });
    assert.equal(routers.customerEnabled, false);
    assert.equal(routers.adminEnabled, false);
});

test('local sandbox rejects empty credentials and production callback configuration', () => {
    assert.equal(payableSandboxEnabled({ ...localSandbox, PAYABLE_MERCHANT_TOKEN: '' }), false);
    assert.equal(payableSandboxEnabled({
        ...localSandbox, PAYABLE_WEBHOOK_URL: 'https://api.southwest.lk/api/gateway/webhooks/payment'
    }), false);
    assert.equal(payableSandboxEnabled({ ...localSandbox, PAYABLE_LOGO_URL: 'https://user@payable-fixture.example.invalid/logo.png' }), false);
});

test('local SDK checkout routes initialize without legacy Business credentials or refund URL', () => {
    const { readPayableConfig, readPayableSdkConfig } = require('../config/payableConfig');
    const { createGatewayRouters } = require('../services/gatewayRouterFactory');
    const env = { ...localSandbox, PAYABLE_REFUND_WEBHOOK_URL: '' };
    delete env.PAYABLE_BUSINESS_KEY;
    delete env.PAYABLE_BUSINESS_TOKEN;

    const config = readPayableSdkConfig(env);
    assert.equal(config.enabled, true);
    assert.deepEqual(config.endpoints, {});
    assert.equal(config.businessKey, undefined);
    assert.equal(config.businessToken, undefined);
    assert.equal(config.refundWebhookUrl, undefined);
    assert.throws(() => readPayableConfig(env), /Invalid PAYable HTTPS URL/);

    const routers = createGatewayRouters({
        env, models: { sequelize: {} }, customerAuth() {},
        testTransport() { assert.fail('Initializing SDK checkout must not contact PAYable'); }
    });
    assert.equal(routers.customerEnabled, true);
    assert.equal(routers.adminEnabled, false);
    delete env.PAYABLE_SDK_ENABLED;
    const explicit = createGatewayRouters({ env: { ...env, PAYABLE_TRANSPORT: 'jsdk' },
        models: { sequelize: {} }, customerAuth() {} });
    assert.equal(explicit.customerEnabled, true);
});

test('local SDK cannot use the staging origin or a separate webhook origin', () => {
    const { readPayableSdkConfig, readGatewayPaymentConfig } = require('../config/payableConfig');
    const origin = 'https://staging.southwest.lk';
    const stagingCallbacks = {
        ...localSandbox,
        PAYABLE_ORIGIN_DOMAIN: origin,
        PAYABLE_SANDBOX_CALLBACK_ORIGIN: origin,
        PAYABLE_RETURN_URL: origin + '/payment-result',
        PAYABLE_WEBHOOK_URL: origin + '/api/gateway/webhooks/payment',
        PAYABLE_LOGO_URL: origin + '/SWLogo.png'
    };
    assert.throws(() => readPayableSdkConfig(stagingCallbacks), /Invalid PAYable SDK callback/);
    assert.deepEqual(readGatewayPaymentConfig(stagingCallbacks), { enabled: false });
    assert.equal(payableSandboxEnabled({
        ...localSandbox,
        PAYABLE_WEBHOOK_URL: 'https://another.example.invalid/api/gateway/webhooks/payment'
    }), false);
});

test('Direct API staging opt-in is mutually exclusive and holds genuine settlement disabled', () => {
    const { payableTransport } = require('../config/payableTransport');
    const { readGatewayPaymentConfig } = require('../config/payableConfig');
    const { payableSandboxSettlementEnabled } = require('../config/payableSandboxSettlementGate');
    const direct = {
        ...validEnv, PAYABLE_TRANSPORT: 'direct_api', PAYABLE_STAGING_DIRECT_API_ENABLED: 'true',
        PAYABLE_STAGING_SDK_ENABLED: 'false', PAYABLE_SDK_ENABLED: 'false', PAYABLE_ENABLED: 'true',
        PAYABLE_APPLICATION_ENABLED: 'true', PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true',
        PAYABLE_ADMIN_ENABLED: 'false', PAYABLE_TEST_ACTUAL_SETTLEMENT: 'false', LOCAL_CARD_PREVIEW: 'false',
        PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false', PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_CURRENCY: 'LKR',
        PAYABLE_BASE_URL: 'https://sandboxipgpayment.payable.lk',
        PAYABLE_ORIGIN_DOMAIN: validEnv.CUSTOMER_APP_URL, PAYABLE_SANDBOX_CALLBACK_ORIGIN: validEnv.CUSTOMER_APP_URL,
        PAYABLE_RETURN_URL: validEnv.CUSTOMER_APP_URL + '/payment-result',
        PAYABLE_WEBHOOK_URL: validEnv.PUBLIC_API_URL + '/api/gateway/webhooks/payment',
        PAYABLE_LOGO_URL: validEnv.CUSTOMER_APP_URL + '/SWLogo.png',
        PAYABLE_MERCHANT_KEY: 'fixture-key', PAYABLE_MERCHANT_TOKEN: 'fixture-merchant',
        PAYABLE_BUSINESS_KEY: 'fixture-business', PAYABLE_BUSINESS_TOKEN: 'fixture-token'
    };
    assert.equal(payableTransport({}), 'direct_api');
    assert.equal(payableTransport({ PAYABLE_SDK_ENABLED: 'malformed' }), null);
    assert.equal(payableTransport({ PAYABLE_SDK_ENABLED: 'true' }), 'jsdk');
    assert.equal(assertStagingRuntimeConfiguration(direct), true);
    assert.equal(payableSandboxEnabled(direct), true);
    assert.equal(payableSandboxSettlementEnabled(direct), false);
    const config = readGatewayPaymentConfig(direct);
    assert.match(config.endpoints.session, /\/ipg\/sandbox\/direct-api$/);
    assert.equal(config.refundWebhookUrl, undefined);
    assert.doesNotMatch(JSON.stringify(config), /fixture-(key|merchant|business|token)/);
    for (const flags of [
        { PAYABLE_TRANSPORT: '' }, { PAYABLE_SDK_ENABLED: 'true' }, { PAYABLE_STAGING_SDK_ENABLED: 'true' },
        { PAYABLE_STAGING_DIRECT_API_ENABLED: 'false' }, { PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true' },
        { PAYABLE_WEBHOOK_URL: 'https://unrelated.invalid/api/gateway/webhooks/payment' },
        { PAYABLE_BUSINESS_TOKEN: '' }, { SANDBOX_DISABLE_EMAILS: 'false' }, { DB_NAME: 'south_west' },
        { PAYABLE_LIVE_ENABLED: 'true' }
    ]) {
        const rejected = { ...direct, ...flags };
        assert.equal(payableSandboxEnabled(rejected), false);
        assert.throws(() => assertStagingRuntimeConfiguration(rejected));
    }
    assert.equal(payableSandboxEnabled({ ...localSandbox, PAYABLE_TRANSPORT: 'direct_api',
        PAYABLE_SDK_ENABLED: 'false', PAYABLE_STAGING_DIRECT_API_ENABLED: 'true' }), false);
});
