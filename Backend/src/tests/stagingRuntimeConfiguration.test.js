'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    assertStagingRuntimeConfiguration
} = require('../config/stagingEnvironment');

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

test('accepts authorized staging runtime configuration', () => {
    assert.equal(
        assertStagingRuntimeConfiguration(validEnv),
        true
    );
});

const restrictedValues = {
    CUSTOMER_APP_URL: 'https://southwest.lk',
    CUSTOMER_FRONTEND_URL: 'https://southwest.lk',
    ADMIN_APP_URL: 'https://admin.southwest.lk',
    PUBLIC_SITE_URL: 'https://southwest.lk',
    PUBLIC_API_URL: 'https://api.southwest.lk',
    FILE_BASE_URL: 'https://api.southwest.lk',
    UPLOAD_ROOT: '/home/southwes/southwest-storage/uploads',
    WARRANTY_STORAGE: '/home/southwes/private/warranty'
};

for (const [name, value] of Object.entries(restrictedValues)) {
    test(`rejects unauthorized ${name}`, () => {
        assert.throws(
            () => assertStagingRuntimeConfiguration({
                ...validEnv,
                [name]: value
            }),
            new RegExp('STAGING_INVALID_' + name)
        );
    });

    test(`rejects missing ${name}`, () => {
        const env = { ...validEnv };
        delete env[name];

        assert.throws(
            () => assertStagingRuntimeConfiguration(env),
            new RegExp('STAGING_INVALID_' + name)
        );
    });
}

const invalidCorsOrigins = [
    ['production customer', 'https://southwest.lk'],
    ['production admin', 'https://admin.southwest.lk'],
    ['wildcard', '*'],
    ['missing admin', 'https://staging.southwest.lk'],
    ['missing customer', 'https://admin-staging.southwest.lk'],
    ['additional production origin',
        validEnv.CORS_ORIGINS + ',https://southwest.lk'],
    ['duplicate customer origin',
        'https://staging.southwest.lk,https://staging.southwest.lk'],
    ['localhost origin',
        'http://localhost:5173,https://admin-staging.southwest.lk'],
    ['empty origins', ''],
    ['missing origins', undefined]
];

for (const [name, value] of invalidCorsOrigins) {
    test(`rejects CORS configuration: ${name}`, () => {
        assert.throws(
            () => assertStagingRuntimeConfiguration({
                ...validEnv,
                CORS_ORIGINS: value
            }),
            /STAGING_INVALID_CORS_ORIGINS/
        );
    });
}

test('accepts reversed staging CORS origin order', () => {
    assert.equal(
        assertStagingRuntimeConfiguration({
            ...validEnv,
            CORS_ORIGINS:
                'https://admin-staging.southwest.lk,https://staging.southwest.lk'
        }),
        true
    );
});

test('accepts whitespace around authorized CORS origins', () => {
    assert.equal(
        assertStagingRuntimeConfiguration({
            ...validEnv,
            CORS_ORIGINS:
                ' https://staging.southwest.lk , https://admin-staging.southwest.lk '
        }),
        true
    );
});

test('rejects enabled warranty video processing', () => {
    assert.throws(
        () => assertStagingRuntimeConfiguration({
            ...validEnv,
            WARRANTY_VIDEO_ENABLED: 'true'
        }),
        /STAGING_WARRANTY_VIDEO_NOT_DISABLED/
    );
});

test('rejects missing warranty video restriction', () => {
    assert.throws(
        () => assertStagingRuntimeConfiguration({
            ...validEnv,
            WARRANTY_VIDEO_ENABLED: undefined
        }),
        /STAGING_WARRANTY_VIDEO_NOT_DISABLED/
    );
});

test('rejects remote warranty worker URL', () => {
    assert.throws(
        () => assertStagingRuntimeConfiguration({
            ...validEnv,
            WARRANTY_WORKER_URL: 'https://worker.example.invalid'
        }),
        /STAGING_REMOTE_WARRANTY_WORKER_NOT_ALLOWED/
    );
});

test('rejects remote warranty worker token', () => {
    assert.throws(
        () => assertStagingRuntimeConfiguration({
            ...validEnv,
            WARRANTY_WORKER_TOKEN: 'dummy-test-token'
        }),
        /STAGING_REMOTE_WARRANTY_WORKER_NOT_ALLOWED/
    );
});

test('rejects production database despite valid runtime URLs', () => {
    assert.throws(
        () => assertStagingRuntimeConfiguration({
            ...validEnv,
            DB_NAME: 'southwes_prod'
        }),
        /STAGING_DATABASE_NOT_AUTHORIZED/
    );
});

test('rejects enabled live payments despite valid runtime URLs', () => {
    assert.throws(
        () => assertStagingRuntimeConfiguration({
            ...validEnv,
            PAYABLE_LIVE_ENABLED: 'true'
        }),
        /STAGING_LIVE_PAYMENTS_NOT_DISABLED/
    );
});

test('rejects disabled email suppression despite valid runtime URLs', () => {
    assert.throws(
        () => assertStagingRuntimeConfiguration({
            ...validEnv,
            SANDBOX_DISABLE_EMAILS: 'false'
        }),
        /STAGING_EMAIL_SUPPRESSION_REQUIRED/
    );
});
