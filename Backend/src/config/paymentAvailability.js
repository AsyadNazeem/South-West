'use strict';

const { requiresStagingProtection } = require('./stagingEnvironment');
const { payableSandboxEnabled } =
    require('./payableSandboxGate');

// Server-side payment availability.
// Never trust frontend payment availability alone.
// Enable providers only after integration verification.

const PAYMENT_AVAILABILITY = Object.freeze({
    cash: true,
    card: false,
    koko: false,
    mintpay: false
});

function isPaymentMethodEnabled(method) {
    const normalized = method === 'cod' ? 'cash' : method;

    if (normalized === 'card') {
        return payableSandboxEnabled();
    }

    return typeof normalized === 'string' &&
        Object.prototype.hasOwnProperty.call(
            PAYMENT_AVAILABILITY,
            normalized
        ) &&
        PAYMENT_AVAILABILITY[normalized] === true;
}

function isPaymentQuoteEnabled(method) {
    const localPreview =
        !requiresStagingProtection() &&
        process.env.NODE_ENV === 'development' &&
        process.env.LOCAL_CARD_PREVIEW === 'true' &&
        ['127.0.0.1', 'localhost'].includes(process.env.DB_HOST);

    return isPaymentMethodEnabled(method) ||
        (localPreview && method === 'card');
}

module.exports = {
    isPaymentQuoteEnabled,
    PAYMENT_AVAILABILITY,
    isPaymentMethodEnabled
};
