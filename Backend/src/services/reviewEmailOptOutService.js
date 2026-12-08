'use strict';

const {
    createHash,
    createHmac,
    timingSafeEqual
} = require('node:crypto');

const {
    ReviewEmailOptOut
} = require('../models');

function normalizeEmail(email) {
    const value = String(email || '')
        .trim()
        .toLowerCase();

    if (
        !value ||
        value.length > 255 ||
        !/^[^\s@]+@[^\s@]+$/.test(value)
    ) {
        throw new Error('Invalid email address');
    }

    return value;
}

function hashEmail(email) {
    return createHash('sha256')
        .update(normalizeEmail(email))
        .digest('hex');
}

function getSecret() {
    const secret = process.env.REVIEW_EMAIL_TOKEN_SECRET;

    if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) {
        throw new Error(
            'Invalid review email token configuration'
        );
    }

    return Buffer.from(secret, 'hex');
}

function signEmailHash(emailHash) {
    if (!/^[a-f0-9]{64}$/.test(emailHash)) {
        throw new Error('Invalid email fingerprint');
    }

    return createHmac('sha256', getSecret())
        .update(`southwest-review-opt-out-v1:${emailHash}`)
        .digest('hex');
}

function generateOptOutToken(email) {
    const emailHash = hashEmail(email);

    return `${emailHash}.${signEmailHash(emailHash)}`;
}

function verifyOptOutToken(token) {
    if (
        typeof token !== 'string' ||
        !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token)
    ) {
        return null;
    }

    const [emailHash, signature] = token.split('.');
    const expected = signEmailHash(emailHash);

    const valid = timingSafeEqual(
        Buffer.from(signature, 'hex'),
        Buffer.from(expected, 'hex')
    );

    return valid ? emailHash : null;
}

async function isReviewEmailOptedOut(email, options = {}) {
    const record = await ReviewEmailOptOut.findOne({
        where: {
            email_hash: hashEmail(email)
        },
        transaction: options.transaction,
        logging: false
    });

    return Boolean(record);
}

async function unsubscribeReviewEmail(token) {
    const emailHash = verifyOptOutToken(token);

    if (!emailHash) {
        const error = new Error(
            'Invalid unsubscribe link.'
        );

        error.status = 400;
        throw error;
    }

    await ReviewEmailOptOut.findOrCreate({
        where: {
            email_hash: emailHash
        },
        defaults: {
            opted_out_at: new Date()
        },
        logging: false
    });

    return true;
}

module.exports = {
    normalizeEmail,
    hashEmail,
    generateOptOutToken,
    verifyOptOutToken,
    isReviewEmailOptedOut,
    unsubscribeReviewEmail
};
