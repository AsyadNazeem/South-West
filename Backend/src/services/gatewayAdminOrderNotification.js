'use strict';

const {
    paidInvoiceTerms,
    checkPaymentOutcome,
    DeliveryFailure
} = require('./gatewayPaymentOutbox');

const {
    loadOrderInvoiceData,
    getOrderInvoiceAttachment
} = require('./invoicePdfService');

const {
    presentOrder,
    emailOrderItems
} = require('./orderPresentation');

const {
    sandboxEmailsDisabled
} = require('../config/sandboxEmailGate');

async function prepareAdminOrderNotification({
    models,
    paymentId,
    invoiceId
}) {
    if (sandboxEmailsDisabled() ||
        !require('../config/payableLiveGate').payableLiveOutboxEnabled()) {
        throw new DeliveryFailure('not_accepted');
    }

    await require('../config/payableLiveDatabaseIdentity')
        .verifyPayableLiveDatabaseIdentity(models.sequelize);

    const paymentRecord = await models.Payment.findByPk(paymentId);

    if (!paymentRecord) {
        throw new DeliveryFailure('financial_state_conflict');
    }

    const record = await loadOrderInvoiceData(paymentRecord.order_id);
    const order = record?.toJSON ? record.toJSON() : record;

    const { payment } = paidInvoiceTerms(
        order, paymentId, invoiceId
    );

    const outcome = await checkPaymentOutcome(
        models, order, payment, undefined, 'live'
    );

    if (outcome?.gatewayStatus !== 'confirmed' ||
        outcome.reconciliationRequired !== false) {
        throw new DeliveryFailure('reconciliation_required');
    }

    const presented = await presentOrder(order);

    let invoiceAttachment = null;

    try {
        invoiceAttachment = await getOrderInvoiceAttachment(
            order.id, { finalOnly: true }
        );
    } catch {
        console.error('Admin order invoice attachment unavailable');
    }

    const address = order.addresses?.find(
        entry => entry.address_type === 'shipping'
    ) || order.addresses?.[0] || null;

    const customerName = [
        order.customer?.first_name,
        order.customer?.last_name
    ].filter(Boolean).join(' ');

    const details = {
        orderNumber: order.order_number,
        orderDate: order.order_date,
        customerName: customerName || address?.recipient_name,
        customerEmail: order.customer_email,
        phone: address?.phone,
        address,
        items: emailOrderItems(presented.items),
        subtotal: order.subtotal,
        discountAmount: order.discount_amount,
        shippingAmount: order.shipping_amount,
        totalAmount: order.total_amount,
        paymentMethod: 'card',
        paymentStatus: 'Paid',
        invoiceAttachment
    };

    // Recheck financial state after preparing the email.
    const refreshed = await loadOrderInvoiceData(order.id);
    const latest = refreshed?.toJSON
        ? refreshed.toJSON() : refreshed;

    const latestTerms = paidInvoiceTerms(
        latest, paymentId, invoiceId
    );

    const latestOutcome = await checkPaymentOutcome(
        models, latest, latestTerms.payment,
        undefined, 'live'
    );

    if (latestOutcome?.gatewayStatus !== 'confirmed' ||
        latestOutcome.reconciliationRequired !== false) {
        throw new DeliveryFailure('reconciliation_required');
    }

    return details;
}

module.exports = { prepareAdminOrderNotification };
