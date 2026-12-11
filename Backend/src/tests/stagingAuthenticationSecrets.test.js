'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const {
    assertStagingAuthenticationSecrets
} = require('../config/stagingEnvironment');

const names = [
    'JWT_SECRET',
    'CUSTOMER_JWT_SECRET',
    'CUSTOMER_VERIFICATION_SECRET',
    'CHECKOUT_QUOTE_SECRET',
    'REVIEW_EMAIL_TOKEN_SECRET'
];

const validEnv = {
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    PAYABLE_LIVE_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true'
};

for (const name of names) {
    validEnv[name] = randomBytes(32).toString('hex');
}

test('accepts independent staging authentication secrets', () => {
    assert.equal(
        assertStagingAuthenticationSecrets(validEnv),
        true
    );
});

for (const name of names) {
    for (const invalid of [
        undefined,
        '',
        'password',
        'a'.repeat(64),
        'z'.repeat(64)
    ]) {
        test('rejects invalid ' + name + ': ' + String(invalid), () => {
            assert.throws(
                () => assertStagingAuthenticationSecrets({
                    ...validEnv,
                    [name]: invalid
                }),
                new RegExp('STAGING_INVALID_SECRET_' + name)
            );
        });
    }
}

test('rejects reused authentication secrets', () => {
    assert.throws(
        () => assertStagingAuthenticationSecrets({
            ...validEnv,
            CUSTOMER_JWT_SECRET: validEnv.JWT_SECRET
        }),
        /STAGING_DUPLICATE_AUTH_SECRET/
    );
});

test('rejects production database configuration', () => {
    assert.throws(
        () => assertStagingAuthenticationSecrets({
            ...validEnv,
            DB_NAME: 'southwes_prod'
        }),
        /STAGING_DATABASE_NOT_AUTHORIZED/
    );
});
