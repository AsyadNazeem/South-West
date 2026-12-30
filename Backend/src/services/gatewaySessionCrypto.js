'use strict';

const {
    randomBytes,
    createCipheriv,
    createDecipheriv
} = require('node:crypto');

function readKey(env) {
    const key = env.PAYABLE_SESSION_ENCRYPTION_KEY;

    if (typeof key !== 'string' || !/^[a-fA-F0-9]{64}$/.test(key)) {
        throw new Error('SESSION_ENCRYPTION_KEY_INVALID');
    }

    return Buffer.from(key, 'hex');
}

function validate(value) {
    if (typeof value !== 'string' ||
        !value.length ||
        Buffer.byteLength(value, 'utf8') > 512 ||
        value.trim() !== value ||
        /[|\x00-\x1f\x7f]/.test(value)) {
        throw new Error('SESSION_INDICATOR_INVALID');
    }
}

function context(value) {
    if (typeof value !== 'string' ||
        !/^payable:(sandbox|live):[1-9][0-9]{0,19}:[A-Za-z0-9_.:-]{1,150}$/.test(value)) {
        throw new Error('SESSION_CONTEXT_INVALID');
    }

    return Buffer.from(value, 'utf8');
}

function encryptIndicator(value, binding, env = process.env) {
    validate(value);

    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', readKey(env), iv);

    cipher.setAAD(context(binding));

    const encrypted = Buffer.concat([
        cipher.update(value, 'utf8'),
        cipher.final()
    ]);

    return [
        'v1',
        iv.toString('hex'),
        cipher.getAuthTag().toString('hex'),
        encrypted.toString('hex')
    ].join(':');
}

function decryptIndicator(value, binding, env = process.env) {
    try {
        const parts = value.split(':');

        if (parts.length !== 4 ||
            parts[0] !== 'v1' ||
            !/^[a-f0-9]{24}$/.test(parts[1]) ||
            !/^[a-f0-9]{32}$/.test(parts[2]) ||
            !/^(?:[a-f0-9]{2}){1,512}$/.test(parts[3])) {
            throw new Error();
        }

        const decipher = createDecipheriv(
            'aes-256-gcm',
            readKey(env),
            Buffer.from(parts[1], 'hex')
        );

        decipher.setAAD(context(binding));
        decipher.setAuthTag(Buffer.from(parts[2], 'hex'));

        const result = Buffer.concat([
            decipher.update(Buffer.from(parts[3], 'hex')),
            decipher.final()
        ]).toString('utf8');

        validate(result);
        return result;
    } catch {
        throw new Error('SESSION_INDICATOR_DECRYPTION_FAILED');
    }
}

module.exports = { encryptIndicator, decryptIndicator, readKey };
