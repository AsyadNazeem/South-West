'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const { Op, QueryTypes } = require('sequelize');
const { amountMinorUnits } = require('../utils/paymentAmount');
const { readPaymentOutcome } = require('./gatewayPaymentOutcome');
const { requiresStagingProtection } = require('../config/stagingEnvironment');

const MAX_ATTEMPTS = 5;
const RETRY_BASE_SECONDS = 60;
const LEASE_SECONDS = 300;
const DELIVERY_TIMEOUT_MS = 30000;
const categories = new Set([
    'not_accepted', 'recipient_rejected', 'recipient_invalid', 'recipient_changed',
    'financial_state_conflict', 'reconciliation_required', 'preparation_failed', 'document_unavailable', 'render_failed',
    'acceptance_unknown', 'retry_exhausted'
]);
const permanent = new Set([
    'recipient_rejected', 'recipient_invalid', 'recipient_changed', 'financial_state_conflict', 'reconciliation_required'
]);

class DeliveryFailure extends Error {
    constructor(category) {
        super(categories.has(category) ? category : 'acceptance_unknown');
        this.category = this.message;
    }
}

function deliveryPolicy({ maxAttempts = MAX_ATTEMPTS, baseDelaySeconds = RETRY_BASE_SECONDS,
    timeoutMs = DELIVERY_TIMEOUT_MS } = {}) {
    for (const [value, max] of [[maxAttempts, 10], [baseDelaySeconds, 900], [timeoutMs, 120000]]) {
        if (!Number.isInteger(value) || value < 1 || value > max) throw new Error('Invalid outbox retry policy');
    }
    return { maxAttempts, baseDelaySeconds, timeoutMs };
}

async function attemptDelivery(transport, payload, timeoutMs) {
    const controller = new AbortController();
    let timeout;
    try {
        const acceptance = await Promise.race([
            Promise.resolve().then(() => transport(payload, { signal: controller.signal })),
            new Promise((_, reject) => {
                timeout = setTimeout(() => {
                    reject(new DeliveryFailure('acceptance_unknown'));
                    controller.abort();
                }, timeoutMs);
            })
        ]);
        if (acceptance?.accepted !== true) throw new DeliveryFailure('acceptance_unknown');
        return typeof acceptance.reference === 'string' &&
            /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(acceptance.reference)
            ? acceptance.reference : null;
    } finally {
        clearTimeout(timeout);
    }
}

async function deliverNext({ sequelize, transport, deduplicates = false, policy, liveOnly = false }) {
    if (typeof transport !== 'function') return 'disabled';
    const verifyLive = async transaction => {
        if (!require('../config/payableLiveGate').payableLiveOutboxEnabled()) {
            throw new Error('LIVE_OUTBOX_DISABLED');
        }
        await require('../config/payableLiveDatabaseIdentity')
            .verifyPayableLiveDatabaseIdentity(sequelize, process.env, transaction);
    };
    if (liveOnly) await verifyLive();

    const { maxAttempts, baseDelaySeconds, timeoutMs } = deliveryPolicy(policy);
    const canReplay = !liveOnly && deduplicates === true;
    const token = randomUUID();
    const row = await sequelize.transaction(async transaction => {
        if (liveOnly) await verifyLive(transaction);
        const [next] = await sequelize.query(`
            SELECT payment_id, invoice_id, attempts, status, manual_retry_attempt
            FROM gateway_payment_outbox
            WHERE status IN ('pending','processing')
              AND available_at <= CURRENT_TIMESTAMP(3)
              ${liveOnly ? `AND EXISTS (
                SELECT 1 FROM gateway_payment_attempts a
                WHERE a.payment_id=gateway_payment_outbox.payment_id
                  AND a.provider='payable' AND a.environment='live'
                  AND a.provenance='live_provider'
              )` : ''}
            ORDER BY available_at, payment_id
            LIMIT 1 FOR UPDATE SKIP LOCKED`,
        { type: QueryTypes.SELECT, transaction });
        if (!next) return null;

        const attemptLimit = Number(next.manual_retry_attempt) === MAX_ATTEMPTS + 1 ? MAX_ATTEMPTS + 1 : maxAttempts;
        const exhausted = Number(next.attempts) >= attemptLimit;
        if ((next.status === 'processing' && !canReplay) || exhausted) {
            await sequelize.query(`UPDATE gateway_payment_outbox
                SET manual_retry_safe_history=IF(status='processing',FALSE,manual_retry_safe_history),
                    status='failed', claim_token=NULL, failure_category=?
                WHERE payment_id=?`, {
                replacements: [next.status === 'processing' ? 'acceptance_unknown' : 'retry_exhausted', next.payment_id],
                transaction
            });
            return { blocked: true };
        }

        await sequelize.query(`
            UPDATE gateway_payment_outbox
            SET manual_retry_safe_history=CASE WHEN status='processing' THEN FALSE
                    WHEN attempts=0 THEN TRUE ELSE manual_retry_safe_history END,
                status='processing', claim_token=?, attempts=attempts+1,
                last_attempt_at=CURRENT_TIMESTAMP(3),
                available_at=TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3))
            WHERE payment_id=?`,
        { replacements: [token, LEASE_SECONDS, next.payment_id], transaction });
        return { ...next, attemptLimit };
    });

    if (!row) return 'idle';
    if (row.blocked) return 'failed';

    let category = null;
    let reference = null;
    try {
        reference = await attemptDelivery(transport, {
            paymentId: row.payment_id,
            invoiceId: row.invoice_id,
            idempotencyKey: 'gateway-payment-confirmed:' + row.payment_id
        }, timeoutMs);
    } catch (error) {
        category = error instanceof DeliveryFailure ? error.category : 'acceptance_unknown';
    }

    const attempts = Number(row.attempts) + 1;
    const retryable = category && !permanent.has(category) &&
        (category !== 'acceptance_unknown' || canReplay);
    const status = !category ? 'sent' : retryable && attempts < row.attemptLimit ? 'pending' : 'failed';
    const delay = Math.min(3600, baseDelaySeconds * 2 ** (attempts - 1));
    const finalize = transaction => sequelize.query(`
        UPDATE gateway_payment_outbox
        SET status=?, sent_at=IF(?='sent', CURRENT_TIMESTAMP(3), NULL),
            available_at=TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3)),
            claim_token=NULL, failure_category=?, acceptance_reference=?,
            manual_retry_safe_history=IF(failure_category='acceptance_unknown',FALSE,manual_retry_safe_history)
        WHERE payment_id=? AND status='processing' AND claim_token=?`,
    {
        replacements: [status, status, status === 'pending' ? delay : 0, category, reference, row.payment_id, token],
        type: QueryTypes.UPDATE,
        ...(transaction ? { transaction } : {})
    });
    const [, affected] = liveOnly
        ? await sequelize.transaction(async transaction => {
            if (!require('../config/payableLiveGate').payableLiveOutboxEnabled()) {
                // A lost lease must never cause an uncertain SMTP delivery to be replayed.
                throw new Error('LIVE_OUTBOX_DISABLED');
            }
            await verifyLive(transaction);
            return finalize(transaction);
        })
        : await finalize();

    if (!affected) return 'lease_lost';
    return status === 'pending' ? 'retry' : status;
}

function recipientFor(order, customer) {
    const recipient = order.customer_email?.trim().toLowerCase();
    if (!recipient || recipient.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        throw new DeliveryFailure('recipient_invalid');
    }
    if (order.customer_id != null && (!customer?.is_active || !customer.email_verified_at ||
        String(customer.id) !== String(order.customer_id) || customer.email?.trim().toLowerCase() !== recipient)) {
        throw new DeliveryFailure('recipient_changed');
    }
    return recipient;
}

function payableAmount(invoice) {
    const minorOrZero = value => typeof value === 'string' && /^0+(\.0{1,2})?$/.test(value)
        ? 0n : amountMinorUnits(value);
    try {
        const total = amountMinorUnits(invoice.total_amount);
        return minorOrZero(invoice.subtotal) - minorOrZero(invoice.discount_amount) +
            minorOrZero(invoice.tax_amount) + minorOrZero(invoice.shipping_amount) === total ? total : null;
    } catch {
        return null;
    }
}

async function readDeliveryData(read) {
    try {
        return await read();
    } catch (error) {
        if (error instanceof DeliveryFailure) throw error;
        throw new DeliveryFailure('preparation_failed');
    }
}

async function checkPaymentOutcome(models, order, payment, transaction, requiredEnvironment) {
    const attempts = await models.GatewayPaymentAttempt.findAll({
        where: { [Op.or]: [{ order_id: order.id }, { payment_id: payment.id }] }, limit: 2, transaction
    });
    const [attempt] = attempts;
    const live = attempts.length === 1 && attempt.environment === 'live' &&
        attempt.provenance === 'live_provider';
    if (requiredEnvironment === 'live' && !live) {
        throw new DeliveryFailure('financial_state_conflict');
    }
    if (live) {
        if (!require('../config/payableLiveGate').payableLiveOutboxEnabled()) {
            throw new DeliveryFailure('financial_state_conflict');
        }
        await require('../config/payableLiveDatabaseIdentity')
            .verifyPayableLiveDatabaseIdentity(models.sequelize, process.env, transaction);
    } else if (attempts.length === 1 && attempt.provenance === 'synthetic_test') {
        if (process.env.NODE_ENV !== 'test' || process.env.GATEWAY_DISPOSABLE_TEST_RUNNER !== 'true' ||
            requiresStagingProtection()) throw new DeliveryFailure('financial_state_conflict');
        await require('./gatewaySettlementService').assertDisposableDatabase(models.sequelize);
    } else if (attempts.length === 1 && attempt.provenance !== 'payable_sdk_sandbox') {
        throw new DeliveryFailure('financial_state_conflict');
    }
    const outcome = await readPaymentOutcome({
        sequelize: models.sequelize, order, payment, attempts, transaction,
        staging: requiresStagingProtection(), environment: live ? 'live' : 'sandbox'
    });
    if (outcome.gatewayStatus !== 'confirmed' || outcome.reconciliationRequired) return outcome;

    const [evidence] = await models.sequelize.query(`
        SELECT id FROM gateway_payment_evidence
        WHERE provider='payable' AND environment=:environment AND status='settled'
          AND merchant_invoice_ref=:merchantReference AND provider_order_id=:providerOrder
          AND provider_transaction_id=:providerTransaction AND currency='LKR'
          AND (signed_status_code='1' OR (:synthetic = 1 AND signed_status_code='9001'))
          AND signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
          AND CAST(signed_amount AS DECIMAL(15,2))=:amount
        LIMIT 1`, {
        type: QueryTypes.SELECT, transaction, logging: false,
        replacements: {
            environment: live ? 'live' : 'sandbox',
            merchantReference: attempt.merchant_invoice_ref, providerOrder: attempt.provider_order_id ?? null,
            providerTransaction: attempt.provider_transaction_id, amount: payment.amount,
            synthetic: Number(attempt.provenance === 'synthetic_test')
        }
    });
    return evidence ? outcome : { gatewayStatus: 'needs_reconciliation', reconciliationRequired: true };
}

function paidInvoiceTerms(order, paymentId, invoiceId) {
    const [invoice] = order?.invoices || [];
    const [payment] = order?.payments || [];
    const amount = invoice && payableAmount(invoice);
    if (!order || order.invoices?.length !== 1 || order.payments?.length !== 1 || !amount || !payment ||
        String(payment.id) !== String(paymentId) || String(invoice.id) !== String(invoiceId) ||
        String(invoice.order_id) !== String(order.id) || String(payment.order_id) !== String(order.id) ||
        String(invoice.customer_id) !== String(order.customer_id) || order.order_type !== 'online' ||
        invoice.invoice_number !== order.invoice_number || payment.payment_method !== 'card' ||
        payment.payment_status !== 'paid' || order.payment_status !== 'paid' || invoice.status !== 'paid' ||
        String(invoice.paid_amount) !== String(payment.amount) || String(invoice.total_amount) !== String(payment.amount) ||
        String(order.total_amount) !== String(payment.amount) || String(invoice.balance_amount) !== '0.00' ||
        ['subtotal', 'discount_amount', 'tax_amount', 'shipping_amount'].some(key =>
            String(order[key]) !== String(invoice[key]))) {
        throw new DeliveryFailure('financial_state_conflict');
    }

    return { invoice, payment, amount };
}

async function preparePaidInvoice({ models, paymentId, invoiceId, transaction,
    loadOrder = require('./invoicePdfService').loadOrderInvoiceData,
    render = require('./invoicePdfService').generateInvoiceDocument, checkOutcome = checkPaymentOutcome,
    liveOnly = false }) {
    const record = await readDeliveryData(async () => {
        const paymentRecord = await models.Payment.findByPk(paymentId, { transaction });
        return paymentRecord && await loadOrder(paymentRecord.order_id, transaction);
    });
    const order = record?.toJSON ? record.toJSON() : record;
    const { invoice, payment, amount } = paidInvoiceTerms(order, paymentId, invoiceId);

    const customer = order.customer_id == null ? null
        : await readDeliveryData(() => models.Customer.findByPk(order.customer_id, { transaction }));
    const to = recipientFor(order, customer);
    let attachment;
    try {
        const invoiceOrder = liveOnly
            ? await require('./orderPresentation').presentOrder(
                order, { images: false }
            )
            : order;

        attachment = await render(invoice, {
            ...invoiceOrder,
            customer_email: to
        });
    } catch {
        throw new DeliveryFailure('render_failed');
    }
    if (attachment?.documentStatus !== 'final' || attachment.invoiceNumber !== invoice.invoice_number ||
        attachment.contentType !== 'application/pdf' || !Buffer.isBuffer(attachment.content) ||
        attachment.content.subarray(0, 5).toString() !== '%PDF-') {
        throw new DeliveryFailure('document_unavailable');
    }
    // Rendering can take long enough for the recipient or financial state to change.
    let latest = order;
    let latestPayment = payment;
    if (!transaction) {
        const refreshed = await readDeliveryData(() => loadOrder(order.id));
        latest = refreshed?.toJSON ? refreshed.toJSON() : refreshed;
        const terms = paidInvoiceTerms(latest, paymentId, invoiceId);
        latestPayment = terms.payment;
        const currentCustomer = latest.customer_id == null ? null
            : await readDeliveryData(() => models.Customer.findByPk(latest.customer_id));
        if (String(latest.customer_id) !== String(order.customer_id) || recipientFor(latest, currentCustomer) !== to) {
            throw new DeliveryFailure('recipient_changed');
        }
        if (terms.amount !== amount || terms.invoice.invoice_number !== invoice.invoice_number ||
            latest.order_number !== order.order_number ||
            ['subtotal', 'discount_amount', 'tax_amount', 'shipping_amount'].some(key =>
                String(terms.invoice[key]) !== String(invoice[key]))) {
            throw new DeliveryFailure('financial_state_conflict');
        }
    }
    const outcome = await readDeliveryData(() => (liveOnly ? checkPaymentOutcome : checkOutcome)(
        models, latest, latestPayment, transaction, liveOnly ? 'live' : undefined));
    if (outcome?.gatewayStatus !== 'confirmed' || outcome.reconciliationRequired !== false) {
        throw new DeliveryFailure('reconciliation_required');
    }
    return {
        to, subject: 'Payment confirmed for ' + order.order_number,
        text: 'Card payment confirmed for order ' + order.order_number + '.\n' +
            'Amount paid and order total: LKR ' + (amount / 100n) + '.' + String(amount % 100n).padStart(2, '0') +
            '\nDelivery charge: LKR ' + invoice.shipping_amount +
            '\nOutstanding balance: LKR 0.00\nPaid invoice: ' + invoice.invoice_number,
        attachments: [attachment]
    };
}

async function deliverNextPaidInvoice({ models, transport, deduplicates, policy, liveOnly = false, ...preparation }) {
    if (typeof transport !== 'function') return 'disabled';

    return deliverNext({
        sequelize: models.sequelize, deduplicates, policy, liveOnly,
        transport: async ({ paymentId, invoiceId, idempotencyKey }, context) => {
            const message = await preparePaidInvoice({ ...preparation, models, paymentId, invoiceId, liveOnly });
            if (liveOnly) {
                if (!require('../config/payableLiveGate').payableLiveOutboxEnabled()) {
                    throw new DeliveryFailure('not_accepted');
                }
                await require('../config/payableLiveDatabaseIdentity')
                    .verifyPayableLiveDatabaseIdentity(models.sequelize);
            }
            if (context.signal.aborted) throw new DeliveryFailure('not_accepted');
            return transport({ ...message, idempotencyKey, paymentId, invoiceId }, context);
        }
    });
}

async function readPaidInvoiceDelivery({ sequelize, order, paymentId, transaction }) {
    const [row] = await sequelize.query(`
        SELECT payment_id, invoice_id, status, attempts, last_attempt_at, available_at,
               sent_at, failure_category, acceptance_reference
        FROM gateway_payment_outbox WHERE payment_id=?`, {
        replacements: [paymentId], transaction, type: QueryTypes.SELECT
    });
    if (!row) return null;

    const address = order.customer_email;
    const reference = row.acceptance_reference;
    return {
        event: 'card_payment_confirmed',
        orderId: String(order.id),
        paymentId: String(row.payment_id),
        invoiceId: String(row.invoice_id),
        recipientMasked: typeof address === 'string' && address.includes('@')
            ? address[0] + '***@***' : null,
        status: row.status,
        attempts: Number(row.attempts),
        lastAttemptAt: row.last_attempt_at,
        nextRetryAt: row.status === 'pending' ? row.available_at : null,
        leaseExpiresAt: row.status === 'processing' ? row.available_at : null,
        acceptedAt: row.sent_at,
        failureCategory: categories.has(row.failure_category) ? row.failure_category : null,
        acceptanceReferenceSuffix: typeof reference === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(reference)
            ? '…' + reference.slice(-4) : null
    };
}

async function runPaidInvoiceWorker({ signal, pollMs = 5000, ...options }) {
    if (typeof options.transport !== 'function') return 'disabled';
    if (!(signal instanceof AbortSignal) || !Number.isInteger(pollMs) || pollMs < 100 || pollMs > 60000) {
        throw new Error('Invalid outbox worker configuration');
    }

    // Finish a claimed delivery before shutdown. A hard stop leaves a recoverable lease.
    while (!signal.aborted) {
        const result = await deliverNextPaidInvoice(options);
        if (result !== 'idle' || signal.aborted) continue;
        try {
            await pause(pollMs, undefined, { signal });
        } catch (error) {
            if (!signal.aborted || error.name !== 'AbortError') throw error;
        }
    }
    return 'stopped';
}

module.exports = {
    deliverNext, deliverNextPaidInvoice, readPaidInvoiceDelivery, runPaidInvoiceWorker, preparePaidInvoice, DeliveryFailure, MAX_ATTEMPTS,
    paidInvoiceTerms, checkPaymentOutcome
};
