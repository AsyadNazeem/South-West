'use strict';

const {
    createHmac,
    createHash,
    timingSafeEqual
} = require('crypto');

function getSecret() {
    const secret = process.env.REVIEW_EMAIL_TOKEN_SECRET;

    if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) {
        throw new Error(
            'Invalid review email token configuration'
        );
    }

    return Buffer.from(secret, 'hex');
}

function normalizeId(value) {
    const id = String(value ?? '');

    if (!/^[1-9][0-9]*$/.test(id)) {
        throw new Error('Invalid invitation identifier');
    }

    return id;
}

function generateReviewToken(
    invitationId,
    invitationItemId
) {
    const payload = [
        'southwest-product-review-v1',
        normalizeId(invitationId),
        normalizeId(invitationItemId)
    ].join(':');

    return createHmac('sha256', getSecret())
        .update(payload)
        .digest('hex');
}

function hashReviewToken(token) {
    if (
        typeof token !== 'string' ||
        !/^[a-f0-9]{64}$/.test(token)
    ) {
        throw new Error('Invalid review token');
    }

    return createHash('sha256')
        .update(token)
        .digest('hex');
}

function verifyReviewToken(token, expectedHash) {
    try {
        if (
            typeof expectedHash !== 'string' ||
            !/^[a-f0-9]{64}$/.test(expectedHash)
        ) {
            return false;
        }

        return timingSafeEqual(
            Buffer.from(hashReviewToken(token), 'hex'),
            Buffer.from(expectedHash, 'hex')
        );
    } catch {
        return false;
    }
}

function getTokenExpiry(now = new Date()) {
    const days = Number(
        process.env.REVIEW_EMAIL_TOKEN_EXPIRY_DAYS || 30
    );

    if (
        !Number.isInteger(days) ||
        days < 1 ||
        days > 365
    ) {
        throw new Error('Invalid review token expiry');
    }

    return new Date(
        now.getTime() + days * 24 * 60 * 60 * 1000
    );
}

module.exports = {
    generateReviewToken,
    hashReviewToken,
    verifyReviewToken,
    getTokenExpiry
};
