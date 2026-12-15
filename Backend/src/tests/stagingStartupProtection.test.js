'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const appPath = path.resolve(__dirname, '../app.js');

const { randomBytes } = require('node:crypto');

const validEnv = Object.freeze({
    JWT_SECRET: randomBytes(32).toString('hex'),
    CUSTOMER_JWT_SECRET: randomBytes(32).toString('hex'),
    CUSTOMER_VERIFICATION_SECRET: randomBytes(32).toString('hex'),
    CHECKOUT_QUOTE_SECRET: randomBytes(32).toString('hex'),
    REVIEW_EMAIL_TOKEN_SECRET: randomBytes(32).toString('hex'),
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',
    DB_PASSWORD: 'dummy-test-password',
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

    UPLOAD_ROOT:
        '/home/southwes/southwest-staging-storage/uploads',

    WARRANTY_STORAGE:
        '/home/southwes/southwest-staging-storage/private/warranty',

    CORS_ORIGINS:
        'https://staging.southwest.lk,https://admin-staging.southwest.lk',

    WARRANTY_VIDEO_ENABLED: 'false',
    WARRANTY_WORKER_URL: '',
    WARRANTY_WORKER_TOKEN: ''
});

function runStartup(overrides = {}) {
    const script = `
        const Module = require('node:module');
        const originalLoad = Module._load;

        const allowed = new Set([
            'node:path',
            './config/sandboxEmailGate',
            './config/stagingEnvironment',
            './stagingEnvironment',
            './payableStagingSdkGate',
            './payableTransport',
            './payableSandboxGate',
            './payableConfig',
            './config/stagingDatabaseIdentity'
        ]);

        Module._load = function(request, parent, isMain) {
            if (
                request === 'node:path' &&
                process.env.TEST_STAGING_DEPLOYMENT === 'true'
            ) {
                const actualPath = originalLoad.apply(
                    this,
                    arguments
                );

                return {
                    ...actualPath,

                    resolve(...segments) {
                        if (
                            parent &&
                            parent.filename.endsWith(
                                '/config/stagingEnvironment.js'
                            ) &&
                            segments.length === 2 &&
                            segments[1] === '../..'
                        ) {
                            return '/home/southwes/southwest-staging-backend';
                        }

                        return actualPath.resolve(...segments);
                    }
                };
            }

            if (request === 'dotenv') {
                return { config() {} };
            }

            if (request === 'express' || request === 'cors') {
                return {};
            }

            if (request === './config/stagingFilesystemIdentity') {
                return {
                    verifyStagingFilesystemIdentity() {
                        process.stderr.write('FILESYSTEM_VERIFICATION_REACHED\\n');

                        if (process.env.TEST_FILESYSTEM_ERROR) {
                            throw new Error(
                                process.env.TEST_FILESYSTEM_ERROR
                            );
                        }

                        return true;
                    }
                };
            }

            if (request === './utils/fileStorage') {
                throw new Error('STARTUP_TEST_BOUNDARY_REACHED');
            }

            if (
                request === ${JSON.stringify(appPath)} ||
                allowed.has(request)
            ) {
                return originalLoad.apply(this, arguments);
            }

            throw new Error('UNEXPECTED_MODULE_BLOCKED');
        };

        require(${JSON.stringify(appPath)});
    `;

    const result = spawnSync(
        process.execPath,
        ['-e', script],
        {
            env: {
                PATH: process.env.PATH || '',
                ...validEnv,
                ...overrides
            },
            encoding: 'utf8',
            timeout: 5000
        }
    );

    assert.ifError(result.error);

    return result;
}

const invalidConfigurations = [
    ['production customer URL', {
        CUSTOMER_APP_URL: 'https://southwest.lk'
    }, 'STAGING_INVALID_CUSTOMER_APP_URL'],

    ['production admin URL', {
        ADMIN_APP_URL: 'https://admin.southwest.lk'
    }, 'STAGING_INVALID_ADMIN_APP_URL'],

    ['production API URL', {
        PUBLIC_API_URL: 'https://api.southwest.lk'
    }, 'STAGING_INVALID_PUBLIC_API_URL'],

    ['production file URL', {
        FILE_BASE_URL: 'https://api.southwest.lk'
    }, 'STAGING_INVALID_FILE_BASE_URL'],

    ['production upload directory', {
        UPLOAD_ROOT: '/home/southwes/southwest-storage/uploads'
    }, 'STAGING_INVALID_UPLOAD_ROOT'],

    ['unauthorized warranty directory', {
        WARRANTY_STORAGE: '/home/southwes/private/warranty'
    }, 'STAGING_INVALID_WARRANTY_STORAGE'],

    ['production CORS origin', {
        CORS_ORIGINS: 'https://southwest.lk'
    }, 'STAGING_INVALID_CORS_ORIGINS'],

    ['missing CORS configuration', {
        CORS_ORIGINS: ''
    }, 'STAGING_INVALID_CORS_ORIGINS'],

    ['enabled warranty video processing', {
        WARRANTY_VIDEO_ENABLED: 'true'
    }, 'STAGING_WARRANTY_VIDEO_NOT_DISABLED'],

    ['remote warranty worker', {
        WARRANTY_WORKER_URL: 'https://worker.example.invalid'
    }, 'STAGING_REMOTE_WARRANTY_WORKER_NOT_ALLOWED'],

    ['remote warranty worker token', {
        WARRANTY_WORKER_TOKEN: 'dummy-test-token'
    }, 'STAGING_REMOTE_WARRANTY_WORKER_NOT_ALLOWED'],

    ['production database', {
        DB_NAME: 'southwes_prod'
    }, 'STAGING_DATABASE_NOT_AUTHORIZED'],

    ['production database user', {
        DB_USER: 'southwes_app'
    }, 'STAGING_DATABASE_NOT_AUTHORIZED'],

    ['external database host', {
        DB_HOST: 'db.example.invalid'
    }, 'STAGING_DATABASE_NOT_AUTHORIZED'],

    ['incorrect database port', {
        DB_PORT: '3307'
    }, 'STAGING_DATABASE_NOT_AUTHORIZED'],

    ['missing application identity', {
        APP_ENV: ''
    }, 'STAGING_ENVIRONMENT_REQUIRED'],

    ['incorrect application identity', {
        APP_ENV: 'production'
    }, 'STAGING_ENVIRONMENT_REQUIRED'],

    ['enabled live payments', {
        PAYABLE_LIVE_ENABLED: 'true'
    }, 'STAGING_LIVE_PAYMENTS_NOT_DISABLED'],

    ['disabled email suppression', {
        SANDBOX_DISABLE_EMAILS: 'false'
    }, 'STAGING_EMAIL_SUPPRESSION_REQUIRED']
];

for (const [name, overrides, expected] of invalidConfigurations) {
    test(`startup rejects ${name}`, () => {
        const result = runStartup(overrides);

        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes(expected));

        assert.doesNotMatch(
            result.stderr,
            /STARTUP_TEST_BOUNDARY_REACHED/
        );

        assert.doesNotMatch(
            result.stderr,
            /UNEXPECTED_MODULE_BLOCKED/
        );

        assert.doesNotMatch(
            result.stderr,
            /FILESYSTEM_VERIFICATION_REACHED/
        );
    });
}

test('valid staging configuration passes initial startup guard', () => {
    const result = runStartup();

    assert.equal(result.status, 1);

    assert.match(
        result.stderr,
        /STARTUP_TEST_BOUNDARY_REACHED/
    );
});


const filesystemErrors = [
    'STAGING_STORAGE_PATH_UNAVAILABLE',
    'STAGING_STORAGE_SYMLINK_NOT_ALLOWED',
    'STAGING_STORAGE_NOT_DIRECTORY',
    'STAGING_STORAGE_RESOLUTION_FAILED',
    'STAGING_STORAGE_IDENTITY_MISMATCH',
    'STAGING_STORAGE_ACCESS_DENIED'
];

for (const error of filesystemErrors) {
    test(`startup rejects filesystem failure: ${error}`, () => {
        const result = runStartup({
            TEST_FILESYSTEM_ERROR: error
        });

        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes(error));

        assert.match(
            result.stderr,
            /FILESYSTEM_VERIFICATION_REACHED/
        );

        assert.doesNotMatch(
            result.stderr,
            /STARTUP_TEST_BOUNDARY_REACHED/
        );

        assert.doesNotMatch(
            result.stderr,
            /UNEXPECTED_MODULE_BLOCKED/
        );
    });
}

test('filesystem verification precedes storage module initialization', () => {
    const result = runStartup();

    const verification = result.stderr.indexOf(
        'FILESYSTEM_VERIFICATION_REACHED'
    );

    const boundary = result.stderr.indexOf(
        'STARTUP_TEST_BOUNDARY_REACHED'
    );

    assert.equal(result.status, 1);
    assert.ok(verification >= 0);
    assert.ok(boundary > verification);
});


test('staging directory rejects copied production configuration', () => {
    const result = runStartup({
        TEST_STAGING_DEPLOYMENT: 'true',
        APP_ENV: 'production',
        DB_NAME: 'southwes_prod',
        DB_USER: 'southwes_app'
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /STAGING_ENVIRONMENT_REQUIRED/);
    assert.doesNotMatch(result.stderr, /FILESYSTEM_VERIFICATION_REACHED/);
    assert.doesNotMatch(result.stderr, /STARTUP_TEST_BOUNDARY_REACHED/);
    assert.doesNotMatch(result.stderr, /UNEXPECTED_MODULE_BLOCKED/);
});

test('staging directory rejects missing environment identities', () => {
    const result = runStartup({
        TEST_STAGING_DEPLOYMENT: 'true',
        APP_ENV: '',
        DB_NAME: '',
        DB_USER: ''
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /STAGING_ENVIRONMENT_REQUIRED/);
    assert.doesNotMatch(result.stderr, /FILESYSTEM_VERIFICATION_REACHED/);
    assert.doesNotMatch(result.stderr, /STARTUP_TEST_BOUNDARY_REACHED/);
    assert.doesNotMatch(result.stderr, /UNEXPECTED_MODULE_BLOCKED/);
});

test('valid staging deployment passes initial protections', () => {
    const result = runStartup({
        TEST_STAGING_DEPLOYMENT: 'true'
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /FILESYSTEM_VERIFICATION_REACHED/);
    assert.match(result.stderr, /STARTUP_TEST_BOUNDARY_REACHED/);
    assert.doesNotMatch(result.stderr, /UNEXPECTED_MODULE_BLOCKED/);
});

test('normal production does not invoke staging filesystem protection', () => {
    const result = runStartup({
        APP_ENV: 'production',
        DB_NAME: 'southwes_prod',
        DB_USER: 'southwes_app',
        SANDBOX_DISABLE_EMAILS: 'false'
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /STARTUP_TEST_BOUNDARY_REACHED/);
    assert.doesNotMatch(result.stderr, /FILESYSTEM_VERIFICATION_REACHED/);
    assert.doesNotMatch(result.stderr, /UNEXPECTED_MODULE_BLOCKED/);
});


for (const name of [
    'JWT_SECRET',
    'CUSTOMER_JWT_SECRET',
    'CUSTOMER_VERIFICATION_SECRET',
    'CHECKOUT_QUOTE_SECRET',
    'REVIEW_EMAIL_TOKEN_SECRET'
]) {
    test('startup rejects missing authentication secret: ' + name, () => {
        const result = runStartup({
            [name]: ''
        });

        assert.equal(result.status, 1);

        assert.match(
            result.stderr,
            new RegExp('STAGING_INVALID_SECRET_' + name)
        );

        assert.doesNotMatch(
            result.stderr,
            /FILESYSTEM_VERIFICATION_REACHED/
        );

        assert.doesNotMatch(
            result.stderr,
            /STARTUP_TEST_BOUNDARY_REACHED/
        );
    });
}

test('startup rejects weak authentication secret', () => {
    const result = runStartup({
        JWT_SECRET: 'password'
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /STAGING_INVALID_SECRET_JWT_SECRET/);
    assert.doesNotMatch(result.stderr, /FILESYSTEM_VERIFICATION_REACHED/);
});

test('startup rejects duplicate authentication secrets', () => {
    const secret = randomBytes(32).toString('hex');

    const result = runStartup({
        JWT_SECRET: secret,
        CUSTOMER_JWT_SECRET: secret
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /STAGING_DUPLICATE_AUTH_SECRET/);
    assert.doesNotMatch(result.stderr, /FILESYSTEM_VERIFICATION_REACHED/);
});


const stagingSdkEnv = Object.freeze({
    PAYABLE_STAGING_SDK_ENABLED: 'true',
    PAYABLE_SANDBOX_CALLBACK_ORIGIN: 'https://staging.southwest.lk',
    PAYABLE_LOGO_URL: 'https://staging.southwest.lk/SWLogo.png',
    PAYABLE_ENABLED: 'true',
    PAYABLE_APPLICATION_ENABLED: 'true',
    PAYABLE_SDK_ENABLED: 'true',
    PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true',
    PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_LIVE_ENABLED: 'false',
    PAYABLE_ADMIN_ENABLED: 'false',
    PAYABLE_TEST_ACTUAL_SETTLEMENT: 'false',
    LOCAL_CARD_PREVIEW: 'false',
    PAYABLE_BASE_URL: 'https://sandboxipgpayment.payable.lk',
    PAYABLE_CURRENCY: 'LKR',
    PAYABLE_ORIGIN_DOMAIN: 'https://staging.southwest.lk',
    PAYABLE_RETURN_URL:
        'https://staging.southwest.lk/payment-result',
    PAYABLE_WEBHOOK_URL:
        'https://api-staging.southwest.lk/api/gateway/webhooks/payment',
    PAYABLE_MERCHANT_KEY: 'synthetic-merchant-key',
    PAYABLE_MERCHANT_TOKEN: 'synthetic-merchant-token'
});

test('authorized staging SDK passes initial startup protections', () => {
    const result = runStartup(stagingSdkEnv);

    assert.match(
        result.stderr,
        /FILESYSTEM_VERIFICATION_REACHED/
    );

    assert.match(
        result.stderr,
        /STARTUP_TEST_BOUNDARY_REACHED/
    );
});

const invalidSdkConfigurations = {
    DB_HOST: '127.0.0.1',
    DB_PORT: undefined,
    PAYABLE_CANCEL_URL: 'https://example.invalid/',
    PAYABLE_LOGO_URL: 'https://staging.southwest.lk/SWLogo.png?extra=1',
    PAYABLE_REFUND_WEBHOOK_URL: 'https://example.invalid/refund',
    PAYABLE_SANDBOX_CALLBACK_ORIGIN: 'https://example.invalid',
    PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'yes',
    PAYABLE_CURRENCY: 'USD',
    PAYABLE_STAGING_SDK_ENABLED: 'false',
    PAYABLE_LIVE_ENABLED: 'true',
    PAYABLE_ENVIRONMENT: 'live',
    PAYABLE_ADMIN_ENABLED: 'true',
    PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true',
    PAYABLE_BUSINESS_KEY: 'synthetic-business-key',
    PAYABLE_BUSINESS_TOKEN: 'synthetic-business-token',
    PAYABLE_MERCHANT_KEY: '',
    PAYABLE_MERCHANT_TOKEN: '',
    PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk',
    PAYABLE_ORIGIN_DOMAIN: 'https://southwest.lk',
    PAYABLE_RETURN_URL: 'https://southwest.lk/payment-result',
    PAYABLE_WEBHOOK_URL:
        'https://api.southwest.lk/api/gateway/webhooks/payment',
    SANDBOX_DISABLE_EMAILS: 'false',
    DB_NAME: 'southwes_prod',
    DB_USER: 'southwes_app',
    MERCHANT_SYNC_ENABLED: 'true',
    REVIEW_EMAIL_WORKER_ENABLED: 'true',
    SMTP_PASS: 'synthetic-password',
    GOOGLE_CLIENT_SECRET: 'synthetic-secret'
};

for (const [name, value] of Object.entries(invalidSdkConfigurations)) {
    test('staging SDK startup rejects unsafe ' + name, () => {
        const result = runStartup({
            ...stagingSdkEnv,
            [name]: value
        });

        assert.notEqual(result.status, 0);

        assert.doesNotMatch(
            result.stderr,
            /FILESYSTEM_VERIFICATION_REACHED|STARTUP_TEST_BOUNDARY_REACHED|UNEXPECTED_MODULE_BLOCKED/
        );

        assert.match(
            result.stderr,
            /Error: (STAGING_|Invalid PAYable|Invalid PAYABLE_MERCHANT_(KEY|TOKEN))/
        );
    });
}


test('authorized staging SDK permits sandbox settlement', () => {
    const result = runStartup({
        ...stagingSdkEnv,
        PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true'
    });

    assert.match(
        result.stderr,
        /FILESYSTEM_VERIFICATION_REACHED/
    );

    assert.match(
        result.stderr,
        /STARTUP_TEST_BOUNDARY_REACHED/
    );
});

test('staging settlement requires explicit SDK authorization', () => {
    const result = runStartup({
        ...stagingSdkEnv,
        PAYABLE_STAGING_SDK_ENABLED: 'false',
        PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true'
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Error: STAGING_/);
    assert.doesNotMatch(
        result.stderr,
        /FILESYSTEM_VERIFICATION_REACHED|STARTUP_TEST_BOUNDARY_REACHED/
    );
});
