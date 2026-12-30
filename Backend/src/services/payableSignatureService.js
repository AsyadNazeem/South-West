'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');

const { amountMinorUnits } = require('../utils/paymentAmount');

function signedField(value) {
    if (typeof value !== 'string' || !value || value.trim() !== value || /[|\x00-\x1f\x7f]/.test(value)) {
        throw new TypeError('Invalid PAYable signature field');
    }
    return value;
}

function sha512(value) {
    return createHash('sha512').update(value, 'utf8').digest('hex').toUpperCase();
}

function signature(fields, token) {
    if (typeof token !== 'string' || !token.trim()) throw new TypeError('Missing PAYable token');
    return sha512([...fields.map(signedField), sha512(token)].join('|'));
}

function paymentSignature({ merchantKey, invoiceId, amount, currencyCode }, merchantToken) {
    amountMinorUnits(amount);
    if (currencyCode !== 'LKR') throw new TypeError('Invalid PAYable currency');
    return signature([merchantKey, invoiceId, amount, currencyCode], merchantToken);
}

function matches(expected, supplied) {
    return typeof supplied === 'string' && supplied.length === 128 && /^[A-F0-9]+$/.test(supplied) &&
        timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(supplied, 'hex'));
}

// Supply the exact wire strings. A JSON parser that coerces decimals to numbers loses signed bytes.
function inspectPaymentWebhook(data, { merchantKey, merchantToken }) {
    try {
        if (data.merchantKey !== merchantKey) {
            return 'MERCHANT_KEY_MISMATCH';
        }

        if (data.payableCurrency !== 'LKR') {
            return 'CURRENCY_INVALID';
        }

        try {
            amountMinorUnits(data.payableAmount);
        } catch (error) {
            if (error instanceof TypeError) {
                return 'AMOUNT_FORMAT_INVALID';
            }
            throw error;
        }

        if (
            typeof data.statusCode !== 'string' ||
            !/^-?\d+$/.test(data.statusCode)
        ) {
            return 'STATUS_CODE_INVALID';
        }

        const expected = signature([
            merchantKey,
            data.payableOrderId,
            data.payableTransactionId,
            data.payableAmount,
            data.payableCurrency,
            data.invoiceNo,
            data.statusCode
        ], merchantToken);

        if (
            typeof data.checkValue !== 'string' ||
            data.checkValue.length !== 128
        ) {
            return 'CHECK_VALUE_LENGTH_INVALID';
        }

        if (!/^[A-F0-9]+$/.test(data.checkValue)) {
            return 'CHECK_VALUE_FORMAT_INVALID';
        }

        if (!matches(expected, data.checkValue)) {
            return 'SIGNATURE_HASH_MISMATCH';
        }

        return 'SIGNATURE_VERIFIED';

    } catch (error) {
        if (error instanceof TypeError) {
            return 'SIGNED_FIELD_INVALID';
        }
        throw error;
    }
}

function verifyPaymentWebhook(data, config) {
    return inspectPaymentWebhook(data, config) ===
        'SIGNATURE_VERIFIED';
}

function verifyRefundWebhook(data, businessToken) {
    try {
        // The provider example calls the formula's refundTransactionId "payableRefundTxId".
        if (data.refundTransactionId !== undefined && data.payableRefundTxId !== undefined &&
            data.refundTransactionId !== data.payableRefundTxId) return false;
        const id = data.refundTransactionId === undefined ? data.payableRefundTxId : data.refundTransactionId;
        return matches(signature([data.orderId, id], businessToken), data.checkValue);
    } catch (error) {
        if (error instanceof TypeError) return false;
        throw error;
    }
}

module.exports = {
    amountMinorUnits,
    paymentSignature,
    verifyPaymentWebhook,
    inspectPaymentWebhook,
    verifyRefundWebhook,
    signedField
};
