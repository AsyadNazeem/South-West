'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');

function amountMinorUnits(amount) {
    if (typeof amount !== 'string' || amount.length > 64 || !/^\d+(?:\.\d{1,2})?$/.test(amount)) {
        throw new TypeError('Invalid PAYable amount');
    }
    const [whole, fraction = ''] = amount.split('.');
    const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    if (minor === 0n) throw new TypeError('Invalid PAYable amount');
    return minor;
}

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
function verifyPaymentWebhook(data, { merchantKey, merchantToken }) {
    try {
        if (data.merchantKey !== merchantKey || data.payableCurrency !== 'LKR') return false;
        amountMinorUnits(data.payableAmount);
        if (typeof data.statusCode !== 'string' || !/^-?\d+$/.test(data.statusCode)) return false;
        return matches(signature([merchantKey, data.payableOrderId, data.payableTransactionId,
            data.payableAmount, data.payableCurrency, data.invoiceNo, data.statusCode], merchantToken), data.checkValue);
    } catch (error) {
        if (error instanceof TypeError) return false;
        throw error;
    }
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

module.exports = { amountMinorUnits, paymentSignature, verifyPaymentWebhook, verifyRefundWebhook, signedField };
