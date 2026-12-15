'use strict';

// Only settled card orders enter sales reporting. Existing COD reporting is unchanged.
function confirmedSalesSql(alias) {
    if (!['Order', 'o'].includes(alias)) throw new Error('Unexpected sales order alias');
    const order = '`' + alias + '`';
    return `(
        ${order}.payment_status IN ('paid', 'partially_refunded', 'refunded')
        OR NOT EXISTS (
            SELECT 1 FROM payments AS payment
            WHERE payment.order_id = ${order}.id AND payment.payment_method = 'card'
        )
    )`;
}

module.exports = { confirmedSalesSql };
