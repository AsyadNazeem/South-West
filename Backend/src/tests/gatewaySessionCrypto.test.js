'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

const {
    encryptIndicator,
    decryptIndicator
} = require('../services/gatewaySessionCrypto');

const env = {
    PAYABLE_SESSION_ENCRYPTION_KEY: randomBytes(32).toString('hex')
};

const binding = 'payable:sandbox:17:session-ref';

test('indicator encryption round trip', () => {
    const value = encryptIndicator('indicator', binding, env);
    assert.ok(!value.includes('indicator'));
    assert.equal(decryptIndicator(value, binding, env), 'indicator');
});

test('encryption uses unique nonces', () => {
    assert.notEqual(
        encryptIndicator('indicator', binding, env),
        encryptIndicator('indicator', binding, env)
    );
});

test('wrong key is rejected', () => {
    const value = encryptIndicator('indicator', binding, env);
    assert.throws(() => decryptIndicator(value, binding, {
        PAYABLE_SESSION_ENCRYPTION_KEY: randomBytes(32).toString('hex')
    }));
});

test('modified ciphertext is rejected', () => {
    const value = encryptIndicator('indicator', binding, env);
    const last = value.endsWith('0') ? '1' : '0';
    assert.throws(() => decryptIndicator(
        value.slice(0, -1) + last, binding, env
    ));
});

test('cross-attempt and cross-environment replay rejected', () => {
    const value = encryptIndicator('indicator', binding, env);

    for (const other of [
        'payable:sandbox:18:session-ref',
        'payable:live:17:session-ref',
        'payable:sandbox:17:other-session'
    ]) {
        assert.throws(() => decryptIndicator(value, other, env));
    }
});

test('missing or invalid encryption key rejected', () => {
    for (const key of [undefined, '', 'invalid']) {
        assert.throws(() => encryptIndicator('indicator', binding, {
            PAYABLE_SESSION_ENCRYPTION_KEY: key
        }));
    }
});

test('invalid indicators rejected', () => {
    for (const value of ['', ' ', 'a|b', 'a\nb', 'x'.repeat(513)]) {
        assert.throws(() => encryptIndicator(value, binding, env));
    }
});

test('invalid context rejected', () => {
    assert.throws(() => encryptIndicator('indicator', '', env));
});

test('malformed ciphertext rejected', () => {
    assert.throws(() => decryptIndicator('invalid', binding, env));
});
