'use strict';

const { QueryTypes } = require('sequelize');

async function lockInvoice({ models, order, payment, transaction, refunded = false, lock = true, fullyRefunded = false }) {
    const invoices = await models.Invoice.findAll({
        where: { order_id: order.id }, limit: 2, transaction, lock: lock ? transaction.LOCK.UPDATE : undefined
    });
    const invoice = invoices[0];
    if (invoices.length !== 1 || !order.invoice_number ||
        invoice.invoice_number !== order.invoice_number ||
        String(invoice.customer_id) !== String(order.customer_id) ||
        invoice.total_amount !== payment.amount ||
        invoice.paid_amount !== (refunded ? payment.amount : '0.00') ||
        invoice.balance_amount !== (refunded ? '0.00' : payment.amount) ||
        (refunded ? invoice.status !== (fullyRefunded ? 'refunded' : 'paid') :
            !['draft', 'issued'].includes(invoice.status))) return null;
    return invoice;
}

async function recordPaid({ sequelize, invoice, payment, transaction }) {
    await invoice.update({ paid_amount: payment.amount, balance_amount: '0.00', status: 'paid' }, { transaction });
    await sequelize.query('INSERT INTO gateway_payment_outbox (payment_id, invoice_id) VALUES (?, ?)', {
        replacements: [payment.id, invoice.id], transaction
    });
}

async function matchesRefundAdjustments({ sequelize, invoice, refunds, transaction, lock = true }) {
    const adjustments = await sequelize.query(
        'SELECT refund_id, amount FROM gateway_invoice_refund_adjustments WHERE invoice_id = ?' + (lock ? ' FOR UPDATE' : ''),
        { replacements: [invoice.id], transaction, type: QueryTypes.SELECT }
    );
    const previous = new Map(refunds.filter(row => row.status === 'completed').map(row => [String(row.id), row.amount]));
    return previous.size === adjustments.length &&
        adjustments.every(row => previous.get(String(row.refund_id)) === row.amount);
}

async function recordRefund({ sequelize, invoice, refund, refunds, full, transaction }) {
    if (!await matchesRefundAdjustments({ sequelize, invoice, refunds, transaction })) return false;
    await sequelize.query('INSERT INTO gateway_invoice_refund_adjustments (refund_id, invoice_id, amount) VALUES (?, ?, ?)', {
        replacements: [refund.id, invoice.id, refund.amount], transaction
    });
    if (full) await invoice.update({ status: 'refunded' }, { transaction });
    return true;
}

module.exports = { lockInvoice, recordPaid, recordRefund, matchesRefundAdjustments };
