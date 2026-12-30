'use strict';

const { payableLiveCheckoutEnabled } =
    require('./payableLiveGate');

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

function isPaymentMethodEnabled(method, env = process.env) {
    const normalized = method === 'cod' ? 'cash' : method;

    if (normalized === 'card') {
        return payableSandboxEnabled(env) ||
            payableLiveCheckoutEnabled(env);
    }

    return typeof normalized === 'string' &&
        Object.prototype.hasOwnProperty.call(
            PAYMENT_AVAILABILITY,
            normalized
        ) &&
        PAYMENT_AVAILABILITY[normalized] === true;
}

function isPaymentQuoteEnabled(method, env = process.env) {
    const localQuote =
        !requiresStagingProtection(env) &&
        env.NODE_ENV === 'development' &&
        ['127.0.0.1', 'localhost'].includes(env.DB_HOST) &&
        (
            env.LOCAL_CARD_PREVIEW === 'true' ||
            (env.APP_ENV === 'development' &&
                env.DB_NAME === 'south_west' &&
                Number(env.DB_PORT || 3306) === 3306 &&
                env.LOCAL_CARD_QUOTATIONS_ENABLED === 'true')
        );

    return isPaymentMethodEnabled(method, env) ||
        (localQuote && method === 'card');
}

module.exports = {
    isPaymentQuoteEnabled,
    PAYMENT_AVAILABILITY,
    isPaymentMethodEnabled
};
