'use strict';

const path = require('node:path');

const STAGING_IDENTITY = Object.freeze({
    appEnvironment: 'staging',
    backendRoot: '/home/southwes/southwest-staging-backend',
    nodeEnvironment: 'production',
    database: 'southwes_staging',
    username: 'southwes_stgapp',
    port: 3306,
    hosts: Object.freeze(['localhost', '127.0.0.1'])
});

function isStagingEnvironment(env = process.env) {
    return env.APP_ENV === STAGING_IDENTITY.appEnvironment;
}

function requiresStagingProtection(
    env = process.env,
    backendRoot = path.resolve(__dirname, '../..')
) {
    return (
        isStagingEnvironment(env) ||
        env.DB_NAME === STAGING_IDENTITY.database ||
        env.DB_USER === STAGING_IDENTITY.username ||
        path.resolve(backendRoot) === STAGING_IDENTITY.backendRoot
    );
}

function hasStagingDatabaseConfiguration(env = process.env) {
    return (
        isStagingEnvironment(env) &&
        env.NODE_ENV === STAGING_IDENTITY.nodeEnvironment &&
        env.DB_NAME === STAGING_IDENTITY.database &&
        env.DB_USER === STAGING_IDENTITY.username &&
        STAGING_IDENTITY.hosts.includes(env.DB_HOST) &&
        Number(env.DB_PORT || 3306) === STAGING_IDENTITY.port
    );
}

const STAGING_RUNTIME = Object.freeze({
    customerOrigin: 'https://staging.southwest.lk',
    adminOrigin: 'https://admin-staging.southwest.lk',
    apiOrigin: 'https://api-staging.southwest.lk',
    uploadRoot: '/home/southwes/southwest-staging-storage/uploads',
    warrantyStorage: '/home/southwes/southwest-staging-storage/private/warranty'
});

function assertStagingAuthenticationSecrets(env = process.env) {
    assertStagingConfiguration(env);

    const names = [
        'JWT_SECRET',
        'CUSTOMER_JWT_SECRET',
        'CUSTOMER_VERIFICATION_SECRET',
        'CHECKOUT_QUOTE_SECRET',
        'REVIEW_EMAIL_TOKEN_SECRET'
    ];

    const values = new Set();

    for (const name of names) {
        const value = env[name];

        if (
            typeof value !== 'string' ||
            !/^[a-f0-9]{64}$/.test(value) ||
            new Set(value).size < 8
        ) {
            throw new Error('STAGING_INVALID_SECRET_' + name);
        }

        if (values.has(value)) {
            throw new Error('STAGING_DUPLICATE_AUTH_SECRET');
        }

        values.add(value);
    }

    return true;
}

function assertStagingRuntimeConfiguration(env = process.env) {
    assertStagingConfiguration(env);

    const requiredValues = {
        CUSTOMER_APP_URL: STAGING_RUNTIME.customerOrigin,
        CUSTOMER_FRONTEND_URL: STAGING_RUNTIME.customerOrigin,
        ADMIN_APP_URL: STAGING_RUNTIME.adminOrigin,
        PUBLIC_SITE_URL: STAGING_RUNTIME.customerOrigin,
        PUBLIC_API_URL: STAGING_RUNTIME.apiOrigin,
        FILE_BASE_URL: STAGING_RUNTIME.apiOrigin,
        UPLOAD_ROOT: STAGING_RUNTIME.uploadRoot,
        WARRANTY_STORAGE: STAGING_RUNTIME.warrantyStorage
    };

    for (const [name, expected] of Object.entries(requiredValues)) {
        if (env[name] !== expected) {
            throw new Error('STAGING_INVALID_' + name);
        }
    }

    const origins = (env.CORS_ORIGINS || '')
        .split(',')
        .map(origin => origin.trim())
        .filter(Boolean);

    if (
        origins.length !== 2 ||
        !origins.includes(STAGING_RUNTIME.customerOrigin) ||
        !origins.includes(STAGING_RUNTIME.adminOrigin)
    ) {
        throw new Error('STAGING_INVALID_CORS_ORIGINS');
    }

    const { payableStagingSdkEnabled, payableStagingDirectApiEnabled } = require('./payableStagingSdkGate');
    const stagingSdk = payableStagingSdkEnabled(env);
    const stagingDirect = payableStagingDirectApiEnabled(env);

    const readOnlyFlag = env.PAYABLE_STAGING_ADMIN_READONLY_ENABLED;

    if (readOnlyFlag !== undefined &&
        readOnlyFlag !== 'false' &&
        (readOnlyFlag !== 'true' || !(stagingSdk || stagingDirect))) {
        throw new Error('STAGING_INVALID_ADMIN_READ_ONLY_CONFIGURATION');
    }

    const sdkIntegrations = new Set([
        'PAYABLE_STAGING_SDK_ENABLED',
        'PAYABLE_ENABLED',
        'PAYABLE_APPLICATION_ENABLED',
        'PAYABLE_SDK_ENABLED',
        'PAYABLE_SANDBOX_CHECKOUT_ENABLED'
    ]);

    if (stagingSdk || stagingDirect) require('./payableConfig').readGatewayPaymentConfig(env);

    const directIntegrations = new Set([
        'PAYABLE_STAGING_DIRECT_API_ENABLED', 'PAYABLE_ENABLED', 'PAYABLE_APPLICATION_ENABLED',
        'PAYABLE_SANDBOX_CHECKOUT_ENABLED'
    ]);
    const disabledIntegrations = [
        'PAYABLE_LIVE_JSDK_ENABLED',
        'PAYABLE_STAGING_DIRECT_SETTLEMENT_ENABLED',
        'PAYABLE_STAGING_DIRECT_API_ENABLED',
        'PAYABLE_STAGING_SDK_ENABLED',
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

    for (const name of disabledIntegrations) {
        if ((stagingSdk && (sdkIntegrations.has(name) || name === 'PAYABLE_SANDBOX_SETTLEMENT_ENABLED')) ||
            (stagingDirect && (directIntegrations.has(name) ||
                (name === 'PAYABLE_STAGING_DIRECT_SETTLEMENT_ENABLED' &&
                    require('./payableDirectSettlementGate')
                        .payableDirectSettlementEnabled(env))))) {
            continue;
        }

        if (env[name] !== undefined && env[name] !== 'false') {
            throw new Error('STAGING_INTEGRATION_NOT_DISABLED_' + name);
        }
    }

    const prohibitedCredentials = [
        'GOOGLE_CLIENT_ID',
        'GOOGLE_CLIENT_SECRET',
        'GOOGLE_OAUTH_STATE_SECRET',
        'GOOGLE_APPLICATION_CREDENTIALS',
        'PAYABLE_MERCHANT_KEY',
        'PAYABLE_MERCHANT_TOKEN',
        'PAYABLE_BUSINESS_KEY',
        'PAYABLE_BUSINESS_TOKEN',
        ...Object.keys(env).filter(key => /^SMTP_(USER|PASS)_/.test(key)),
        'SMTP_USER',
        'SMTP_PASS',
        'BREVO_SMTP_LOGIN',
        'BREVO_SMTP_KEY'
    ];

    for (const name of prohibitedCredentials) {
        if (((stagingSdk || stagingDirect) &&
            ['PAYABLE_MERCHANT_KEY', 'PAYABLE_MERCHANT_TOKEN'].includes(name)) ||
            (stagingDirect && ['PAYABLE_BUSINESS_KEY', 'PAYABLE_BUSINESS_TOKEN'].includes(name))) {
            continue;
        }

        if (env[name]) {
            throw new Error('STAGING_CREDENTIAL_NOT_ALLOWED_' + name);
        }
    }

    if (env.WARRANTY_VIDEO_ENABLED !== 'false') {
        throw new Error('STAGING_WARRANTY_VIDEO_NOT_DISABLED');
    }

    if (env.WARRANTY_WORKER_URL || env.WARRANTY_WORKER_TOKEN) {
        throw new Error('STAGING_REMOTE_WARRANTY_WORKER_NOT_ALLOWED');
    }

    return true;
}

function assertStagingConfiguration(env = process.env) {
    if (!isStagingEnvironment(env)) {
        throw new Error('STAGING_ENVIRONMENT_REQUIRED');
    }

    if (!hasStagingDatabaseConfiguration(env)) {
        throw new Error('STAGING_DATABASE_NOT_AUTHORIZED');
    }

    if (env.PAYABLE_LIVE_ENABLED !== 'false') {
        throw new Error('STAGING_LIVE_PAYMENTS_NOT_DISABLED');
    }

    if (env.SANDBOX_DISABLE_EMAILS !== 'true') {
        throw new Error('STAGING_EMAIL_SUPPRESSION_REQUIRED');
    }

    return true;
}

module.exports = {
    STAGING_RUNTIME,
    assertStagingAuthenticationSecrets,
    assertStagingRuntimeConfiguration,
    STAGING_IDENTITY,
    isStagingEnvironment,
    requiresStagingProtection,
    hasStagingDatabaseConfiguration,
    assertStagingConfiguration
};
