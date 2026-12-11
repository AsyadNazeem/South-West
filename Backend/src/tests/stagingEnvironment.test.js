'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    isStagingEnvironment,
    hasStagingDatabaseConfiguration,
    assertStagingConfiguration
} = require('../config/stagingEnvironment');

const validEnv = Object.freeze({
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    PAYABLE_LIVE_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true'
});

test('recognizes explicit staging environment', () => {
    assert.equal(isStagingEnvironment(validEnv), true);
});

test('accepts authorized staging configuration', () => {
    assert.equal(hasStagingDatabaseConfiguration(validEnv), true);
    assert.equal(assertStagingConfiguration(validEnv), true);
});

test('accepts loopback database host', () => {
    assert.equal(assertStagingConfiguration({
        ...validEnv,
        DB_HOST: '127.0.0.1'
    }), true);
});

test('rejects production database', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        DB_NAME: 'southwes_prod'
    }), /STAGING_DATABASE_NOT_AUTHORIZED/);
});

test('rejects production database user', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        DB_USER: 'southwes_app'
    }), /STAGING_DATABASE_NOT_AUTHORIZED/);
});

test('rejects local development database', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        DB_NAME: 'south_west'
    }), /STAGING_DATABASE_NOT_AUTHORIZED/);
});

test('rejects external database host', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        DB_HOST: 'db.example.invalid'
    }), /STAGING_DATABASE_NOT_AUTHORIZED/);
});

test('rejects unauthorized database port', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        DB_PORT: '3307'
    }), /STAGING_DATABASE_NOT_AUTHORIZED/);
});

test('rejects incorrect Node environment', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        NODE_ENV: 'development'
    }), /STAGING_DATABASE_NOT_AUTHORIZED/);
});

test('rejects missing staging identity', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        APP_ENV: undefined
    }), /STAGING_ENVIRONMENT_REQUIRED/);
});

test('rejects production application identity', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        APP_ENV: 'production'
    }), /STAGING_ENVIRONMENT_REQUIRED/);
});

test('rejects enabled live payments', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        PAYABLE_LIVE_ENABLED: 'true'
    }), /STAGING_LIVE_PAYMENTS_NOT_DISABLED/);
});

test('requires explicit live payment restriction', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        PAYABLE_LIVE_ENABLED: undefined
    }), /STAGING_LIVE_PAYMENTS_NOT_DISABLED/);
});

test('rejects disabled email suppression', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        SANDBOX_DISABLE_EMAILS: 'false'
    }), /STAGING_EMAIL_SUPPRESSION_REQUIRED/);
});

test('rejects missing email suppression configuration', () => {
    assert.throws(() => assertStagingConfiguration({
        ...validEnv,
        SANDBOX_DISABLE_EMAILS: undefined
    }), /STAGING_EMAIL_SUPPRESSION_REQUIRED/);
});
