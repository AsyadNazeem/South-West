'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    sandboxEmailsDisabled
} = require('../config/sandboxEmailGate');

const stagingEnv = Object.freeze({
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',
    DB_HOST: 'localhost',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true'
});

const localSandboxEnv = Object.freeze({
    NODE_ENV: 'development',
    PAYABLE_ENVIRONMENT: 'sandbox',
    SANDBOX_DISABLE_EMAILS: 'true',
    DB_HOST: 'localhost',
    DB_NAME: 'south_west'
});

const productionEnv = Object.freeze({
    APP_ENV: 'production',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_prod',
    DB_USER: 'southwes_app',
    DB_HOST: 'localhost'
});

test('suppresses permanent staging emails', () => {
    assert.equal(sandboxEmailsDisabled(stagingEnv), true);
});

test('suppresses staging emails when PAYable is enabled', () => {
    assert.equal(sandboxEmailsDisabled({
        ...stagingEnv,
        PAYABLE_ENABLED: 'true'
    }), true);
});

test('suppresses staging emails without PAYable environment', () => {
    assert.equal(sandboxEmailsDisabled({
        ...stagingEnv,
        PAYABLE_ENVIRONMENT: undefined
    }), true);
});

test('suppresses staging emails with live payment misconfiguration', () => {
    assert.equal(sandboxEmailsDisabled({
        ...stagingEnv,
        PAYABLE_ENVIRONMENT: 'live'
    }), true);
});

test('suppresses staging emails when suppression flag is false', () => {
    assert.equal(sandboxEmailsDisabled({
        ...stagingEnv,
        SANDBOX_DISABLE_EMAILS: 'false'
    }), true);
});

test('suppresses staging emails when suppression flag is missing', () => {
    assert.equal(sandboxEmailsDisabled({
        ...stagingEnv,
        SANDBOX_DISABLE_EMAILS: undefined
    }), true);
});

test('recognizes staging application identity alone', () => {
    assert.equal(sandboxEmailsDisabled({
        APP_ENV: 'staging'
    }), true);
});

test('recognizes staging database identity alone', () => {
    assert.equal(sandboxEmailsDisabled({
        DB_NAME: 'southwes_staging'
    }), true);
});

test('recognizes staging database username alone', () => {
    assert.equal(sandboxEmailsDisabled({
        DB_USER: 'southwes_stgapp'
    }), true);
});

test('suppresses staging with incorrect application identity', () => {
    assert.equal(sandboxEmailsDisabled({
        ...stagingEnv,
        APP_ENV: 'production'
    }), true);
});

test('suppresses staging with incorrect database identity', () => {
    assert.equal(sandboxEmailsDisabled({
        ...stagingEnv,
        DB_NAME: 'southwes_prod',
        DB_USER: 'southwes_app'
    }), true);
});

test('preserves local sandbox suppression', () => {
    assert.equal(sandboxEmailsDisabled(localSandboxEnv), true);
});

test('preserves local loopback sandbox suppression', () => {
    assert.equal(sandboxEmailsDisabled({
        ...localSandboxEnv,
        DB_HOST: '127.0.0.1'
    }), true);
});

test('preserves local behaviour when suppression is disabled', () => {
    assert.equal(sandboxEmailsDisabled({
        ...localSandboxEnv,
        SANDBOX_DISABLE_EMAILS: 'false'
    }), false);
});

test('preserves local behaviour for non-sandbox environment', () => {
    assert.equal(sandboxEmailsDisabled({
        ...localSandboxEnv,
        PAYABLE_ENVIRONMENT: 'live'
    }), false);
});

test('preserves local external host restriction', () => {
    assert.equal(sandboxEmailsDisabled({
        ...localSandboxEnv,
        DB_HOST: 'db.example.invalid'
    }), false);
});

test('preserves production email behaviour', () => {
    assert.equal(sandboxEmailsDisabled(productionEnv), false);
});

test('preserves production behaviour with sandbox suppression flag', () => {
    assert.equal(sandboxEmailsDisabled({
        ...productionEnv,
        PAYABLE_ENVIRONMENT: 'sandbox',
        SANDBOX_DISABLE_EMAILS: 'true'
    }), false);
});

test('preserves behaviour without environment configuration', () => {
    assert.equal(sandboxEmailsDisabled({}), false);
});


test('staging deployment suppresses email with copied production settings', () => {
    assert.equal(
        sandboxEmailsDisabled({
            APP_ENV: 'production',
            NODE_ENV: 'production',
            DB_NAME: 'southwes_prod',
            DB_USER: 'southwes_app',
            SANDBOX_DISABLE_EMAILS: 'false'
        }, '/home/southwes/southwest-staging-backend'),
        true
    );
});

test('staging deployment suppresses email without environment identities', () => {
    assert.equal(
        sandboxEmailsDisabled(
            {},
            '/home/southwes/southwest-staging-backend'
        ),
        true
    );
});

test('production deployment preserves normal email behaviour', () => {
    assert.equal(
        sandboxEmailsDisabled({
            APP_ENV: 'production',
            NODE_ENV: 'production',
            DB_NAME: 'southwes_prod',
            DB_USER: 'southwes_app'
        }, '/home/southwes/southwest-backend'),
        false
    );
});
