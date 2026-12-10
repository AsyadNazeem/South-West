'use strict';

function checkoutPaymentStatus(method) {
    // Checkout never confirms receipt of money.
    // Card payments require a separate verified gateway outcome.
    return method === 'card' ? 'pending' : 'unpaid';
}

module.exports = { checkoutPaymentStatus };
