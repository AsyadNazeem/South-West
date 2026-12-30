'use strict';

const { QueryTypes } = require('sequelize');
const { MAX_ATTEMPTS, DeliveryFailure, preparePaidInvoice, readPaidInvoiceDelivery } = require('./gatewayPaymentOutbox');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const temporary = new Set(['not_accepted', 'preparation_failed', 'render_failed', 'document_unavailable']);
const knownBlocks = new Set(['recipient_invalid', 'recipient_changed', 'recipient_rejected',
    'financial_state_conflict', 'reconciliation_required', 'retry_exhausted']);
const moduleName = 'gateway_notification_retry';
const fault = (code, reason) => Object.assign(new Error(code), { code, reason });

function id(value) {
    const text = String(value ?? '');
    if ((typeof value === 'number' && !Number.isSafeInteger(value)) ||
        !/^[1-9][0-9]{0,19}$/.test(text) || BigInt(text) > 18446744073709551615n) throw fault('INVALID_IDENTIFIER');
    return text;
}

function retryDecision(row) {
    if (row.status === 'sent' || row.sent_at != null || row.acceptance_reference != null) return 'accepted';
    if (row.status === 'processing' || row.claim_token != null) {
        return Number(row.due) ? 'interrupted_claim' : 'active_claim';
    }
    if (row.status === 'pending') {
        if (row.manual_retry_attempt != null) return 'manual_retry_scheduled';
        return Number(row.attempts) ? 'automatic_retry_scheduled' : 'awaiting_delivery';
    }
    if (row.failure_category === 'acceptance_unknown') return 'acceptance_unknown';
    if (knownBlocks.has(row.failure_category)) return row.failure_category;
    if (row.manual_retry_attempt != null) return 'manual_allowance_used';
    if (row.status !== 'failed' || !temporary.has(row.failure_category) || !Number(row.manual_retry_safe_history) ||
        row.last_attempt_at == null ||
        Number(row.attempts) !== MAX_ATTEMPTS || !Number(row.due)) return 'delivery_history_requires_review';
    return 'eligible';
}

function createGatewayNotificationRetry({ models }) {
    const { sequelize, Order, Payment } = models;
    const select = (sql, replacements, transaction) => sequelize.query(sql, {
        replacements, transaction, type: QueryTypes.SELECT, logging: false
    });

    async function readEvent(paymentId, transaction, lock = false) {
        const candidate = await Payment.findByPk(paymentId, { transaction });
        const options = { transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {}) };
        const order = candidate && await Order.findByPk(candidate.order_id, options);
        const payment = order && await Payment.findByPk(paymentId, options);
        if (!order || order.order_type !== 'online' || !payment || payment.payment_method !== 'card' ||
            String(payment.order_id) !== String(order.id)) throw fault('PAYMENT_UNAVAILABLE');
        const [row] = await select(`SELECT *, available_at<=CURRENT_TIMESTAMP(3) due
            FROM gateway_payment_outbox WHERE payment_id=? ${lock ? 'FOR UPDATE' : ''}`, [paymentId], transaction);
        if (!row) throw fault('PAYMENT_UNAVAILABLE');
        return { row, order, payment };
    }

    async function verify(row, transaction) {
        const reason = retryDecision(row);
        if (reason !== 'eligible') return reason;
        try {
            await preparePaidInvoice({ models, paymentId: row.payment_id, invoiceId: row.invoice_id, transaction });
            return 'eligible';
        } catch (error) {
            return error instanceof DeliveryFailure ? error.category : 'preparation_failed';
        }
    }

    async function auditHistory(paymentId, transaction, key) {
        return select(`SELECT CAST(id AS CHAR) id, CAST(user_id AS CHAR) operatorId, created_at requestedAt,
            JSON_UNQUOTE(JSON_EXTRACT(old_values,'$.status')) previousStatus,
            JSON_UNQUOTE(JSON_EXTRACT(old_values,'$.failureCategory')) previousFailure,
            CAST(JSON_UNQUOTE(JSON_EXTRACT(old_values,'$.attempts')) AS UNSIGNED) previousAttempts,
            JSON_UNQUOTE(JSON_EXTRACT(new_values,'$.scheduledAt')) scheduledAt, request_id correlationId
            FROM audit_logs WHERE module=? AND entity_type='gateway_notification' AND entity_id=?
            ${key ? 'AND request_id=?' : ''} ORDER BY id DESC LIMIT ${key ? '1 FOR UPDATE' : 20}`,
        key ? [moduleName, paymentId, key] : [moduleName, paymentId], transaction);
    }

    async function context({ paymentId }) {
        const key = id(paymentId);
        return sequelize.transaction({ isolationLevel: 'REPEATABLE READ' }, async transaction => {
            const { row, order, payment } = await readEvent(key, transaction);
            const reason = await verify(row, transaction);
            const delivery = await readPaidInvoiceDelivery({
                sequelize, order, paymentId: key, transaction
            });
            return { ...delivery, orderReference: order.order_number, paymentReference: payment.payment_reference,
                canRetry: reason === 'eligible', reason, audit: await auditHistory(key, transaction) };
        });
    }

    async function schedule({ paymentId, operatorId, input }) {
        const key = id(paymentId);
        const operator = id(operatorId);
        if (!input || Object.keys(input).length !== 2 || input.confirmed !== true ||
            typeof input.idempotencyKey !== 'string' || !UUID.test(input.idempotencyKey)) {
            throw fault('INVALID_NOTIFICATION_RETRY');
        }
        const correlation = input.idempotencyKey.toLowerCase();
        return sequelize.transaction(async transaction => {
            const { row, order } = await readEvent(key, transaction, true);
            const [previous] = await auditHistory(key, transaction, correlation);
            if (previous) {
                if (previous.operatorId !== operator) throw fault('NOTIFICATION_RETRY_CONFLICT');
                return { paymentId: key, scheduledAt: previous.scheduledAt, auditId: previous.id };
            }
            const reason = await verify(row, transaction);
            if (reason !== 'eligible') throw fault('NOTIFICATION_RETRY_BLOCKED', reason);

            await sequelize.query(`UPDATE gateway_payment_outbox
                SET status='pending', available_at=CURRENT_TIMESTAMP(3), manual_retry_attempt=? WHERE payment_id=?`, {
                replacements: [MAX_ATTEMPTS + 1, key], transaction, logging: false
            });
            const [scheduled] = await select('SELECT available_at FROM gateway_payment_outbox WHERE payment_id=?', [key], transaction);
            const scheduledAt = new Date(scheduled.available_at).toISOString();
            const audit = await require('./auditLogService').recordAuditLog({
                userId: operator, action: 'schedule_manual_retry', module: moduleName,
                entityType: 'gateway_notification', entityId: key, requestId: correlation,
                oldValues: { status: row.status, failureCategory: row.failure_category, attempts: Number(row.attempts) },
                newValues: { status: 'pending', reason: 'confirmed_non_acceptance', scheduledAt,
                    paymentId: key, orderId: String(order.id), invoiceId: String(row.invoice_id) },
                transaction
            });
            return { paymentId: key, scheduledAt, auditId: String(audit.id) };
        });
    }

    return { context, schedule };
}

module.exports = { createGatewayNotificationRetry, retryDecision };
