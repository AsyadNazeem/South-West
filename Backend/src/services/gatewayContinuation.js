'use strict';

const { amountMinorUnits } = require('../utils/paymentAmount');
const { lockInvoice } = require('./gatewayInvoiceSettlement');
const { prepareReservations, reacquireReservations } = require('./gatewayStockReservationService');
const { readTerminalHistory, checkoutTermsMatch } = require('./gatewayReplacement');

function unavailable(reason) {
    return { action: 'none', reason };
}

async function evaluateContinuation({ models, order, payment, attempts, transaction, lock = false, outcome,
    verifyReplacement, acquire = false, replacementAttemptId, resumeExisting = false }) {
    if (['paid', 'refunded', 'partially_refunded'].includes(order.payment_status)) {
        return unavailable('PAYMENT_COMPLETED');
    }
    const replacement = attempts.length > 0 && typeof verifyReplacement === 'function';
    if (outcome === 'needs_reconciliation' || (attempts.length > 1 && !replacement)) {
        return unavailable('PAYMENT_REVIEW_REQUIRED');
    }
    const resume = resumeExisting === true && !replacement && attempts.length === 1 &&
        attempts[0].status === 'awaiting_payment' &&
        ['awaiting_payment', 'provider_attempt_failed'].includes(outcome);
    if (attempts.length && !replacement && !resume) {
        return unavailable(['terminal_failure', 'terminal_cancellation'].includes(outcome)
            ? 'TERMINAL_RETRY_UNAVAILABLE' : 'EARLIER_ATTEMPT_UNRESOLVED');
    }
    if (order.order_type !== 'online' || order.status !== 'pending' || order.payment_status !== 'unpaid' ||
        payment.payment_method !== 'card' ||
        !(replacement ? ['failed', 'cancelled', 'pending'].includes(payment.payment_status) : payment.payment_status === 'pending') ||
        payment.transaction_reference ||
        (order.fulfillment_status != null && order.fulfillment_status !== 'unfulfilled')) {
        return unavailable('PAYMENT_UNAVAILABLE');
    }

    if (replacement) {
        if (attempts.some(attempt => ['created', 'session_requested', 'awaiting_payment', 'unknown'].includes(attempt.status))) {
            return unavailable('EARLIER_ATTEMPT_UNRESOLVED');
        }
        const history = await readTerminalHistory({ sequelize: models.sequelize, attempts, order, payment, transaction, lock });
        if (!history || history.blocked) return unavailable('PAYMENT_REVIEW_REQUIRED');
        const prior = attempts.at(-1);
        const proof = history.audits.get(String(prior.id));
        if ((acquire && String(prior.id) !== replacementAttemptId) ||
            (prior.status !== 'expired' && payment.payment_status !== prior.status) ||
            (prior.status === 'expired' && payment.payment_status !== 'failed') ||
            await verifyReplacement({ attemptId: String(prior.id), digest: proof.event_digest, status: prior.status }) !== true) {
            return unavailable('TERMINAL_RETRY_UNAVAILABLE');
        }
    }

    const invoice = await lockInvoice({ models, order, payment, transaction, lock });
    if (!invoice) return unavailable('ORDER_TERMS_REVIEW_REQUIRED');

    try {
        const money = value => /^0+(\.0{1,2})?$/.test(value) ? 0n : amountMinorUnits(value);
        for (const field of ['subtotal', 'discount_amount', 'tax_amount', 'shipping_amount', 'total_amount']) {
            if (money(order[field]) !== money(invoice[field])) return unavailable('ORDER_TERMS_REVIEW_REQUIRED');
        }
        if (money(order.subtotal) - money(order.discount_amount) + money(order.tax_amount) +
            money(order.shipping_amount) !== amountMinorUnits(payment.amount)) {
            return unavailable('ORDER_TERMS_REVIEW_REQUIRED');
        }
    } catch {
        return unavailable('ORDER_TERMS_REVIEW_REQUIRED');
    }

    const reservations = await prepareReservations({
        models, order, transaction, lock, verifyCatalog: true, allowReleased: replacement
    });
    if (typeof reservations === 'string') return unavailable('RESERVED_STOCK_UNAVAILABLE');
    if (replacement) {
        if (!(await checkoutTermsMatch({ models, order, transaction }))) return unavailable('REQUOTE_REQUIRED');
        if (acquire) {
            if (!lock || !transaction) throw new Error('Locked replacement transaction required');
            await reacquireReservations({ models, prepared: reservations, transaction });
            await payment.update({ payment_status: 'pending' }, { transaction });
        }
        return { action: 'dispatch_replacement', reason: 'REPLACEMENT_AVAILABLE', attemptId: String(attempts.at(-1).id) };
    }
    if (resume) return { action: 'resume_existing', reason: 'EXISTING_SESSION_AVAILABLE' };
    return { action: 'dispatch_first', reason: 'FIRST_DISPATCH_AVAILABLE' };
}

module.exports = { evaluateContinuation };
