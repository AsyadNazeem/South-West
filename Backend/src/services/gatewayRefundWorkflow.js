'use strict';

const { randomUUID } = require('node:crypto');
const { Op, QueryTypes } = require('sequelize');
const { amountMinorUnits } = require('../utils/paymentAmount');
const { lockInvoice, matchesRefundAdjustments } = require('./gatewayInvoiceSettlement');

const reasons = new Set(['customer_return', 'order_cancellation', 'duplicate_payment', 'billing_correction']);
const actions = new Set(['approve', 'reject', 'withdraw', 'prepare']);
const actionState = { approve: 'approved', reject: 'rejected', withdraw: 'withdrawn', prepare: 'prepared' };
const scope = { provider: 'payable', environment: 'sandbox' };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const validReference = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,150}$/.test(value);
const fault = code => Object.assign(new Error(code), { code });

function validId(value) {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw fault('INVALID_IDENTIFIER');
    const id = String(value ?? '');
    if (!/^[1-9][0-9]{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n) throw fault('INVALID_IDENTIFIER');
    return id;
}

function exactAmount(value) {
    try {
        const amount = amountMinorUnits(value);
        if (amount > 999999999999999n) throw Error();
        return (amount / 100n) + '.' + String(amount % 100n).padStart(2, '0');
    } catch {
        throw fault('INVALID_REFUND_REQUEST');
    }
}

function createGatewayRefundWorkflow({ models, env = process.env, syntheticTransport }) {
    const { sequelize, Order, Payment, GatewayPaymentAttempt: Attempt, GatewayRefund: Refund } = models;
    const query = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction, logging: false });
    const select = (sql, replacements, transaction) => sequelize.query(sql, {
        replacements, transaction, type: QueryTypes.SELECT, logging: false
    });

    async function load(paymentId, transaction, write = true) {
        const options = { transaction, ...(write ? { lock: transaction.LOCK.UPDATE } : {}) };
        const candidate = await Payment.findByPk(paymentId, { transaction });
        const order = candidate && await Order.findByPk(candidate.order_id, options);
        if (!order || order.order_type !== 'online') throw fault('PAYMENT_UNAVAILABLE');
        const payments = await Payment.findAll({ ...options, where: { order_id: order.id }, limit: 2 });
        const payment = payments.find(row => String(row.id) === paymentId);
        if (!payment || payment.payment_method !== 'card') throw fault('PAYMENT_UNAVAILABLE');
        const attempts = await Attempt.findAll({
            ...options, limit: 2, where: { [Op.or]: [{ payment_id: payment.id }, { order_id: order.id }] }
        });
        const attempt = attempts.length === 1 ? attempts[0] : null;
        const refunds = attempt ? await Refund.findAll({ ...options, where: { attempt_id: attempt.id } }) : [];
        return { order, payment, attempt, refunds, attempts, paymentCount: payments.length };
    }

    async function eligibility(state, transaction, lock) {
        const { order, payment, attempt, refunds, attempts, paymentCount } = state;
        if (paymentCount !== 1 || attempts.length > 1) return { reason: 'AMBIGUOUS_PAYMENT_HISTORY' };
        if (!attempt || attempt.status !== 'confirmed' || !['paid', 'partially_refunded', 'refunded'].includes(payment.payment_status)) {
            return { reason: 'PAYMENT_NOT_REFUNDABLE' };
        }
        const synthetic = attempt.provenance === 'synthetic_test';
        if (synthetic) {
            if (env.NODE_ENV !== 'test' || process.env.NODE_ENV !== 'test' ||
                process.env.GATEWAY_DISPOSABLE_TEST_RUNNER !== 'true' ||
                require('../config/stagingEnvironment').requiresStagingProtection(env)) {
                return { reason: 'REFUND_SCOPE_UNAVAILABLE' };
            }
            await require('./gatewaySettlementService').assertDisposableDatabase(sequelize);
        }
        if (env.NODE_ENV === 'production' || env.PAYABLE_ENVIRONMENT === 'live' || env.PAYABLE_LIVE_ENABLED === 'true' ||
            require('../config/stagingEnvironment').requiresStagingProtection(env) || attempt.environment !== scope.environment ||
            (!synthetic && attempt.provenance !== 'payable_sdk_sandbox') ||
            !validReference(attempt.provider_order_id) || !validReference(attempt.provider_transaction_id) ||
            refunds.some(row => row.status === 'completed' && !validReference(row.provider_refund_transaction_id))) {
            return { reason: 'REFUND_SCOPE_UNAVAILABLE' };
        }

        const summary = require('./gatewayAdminService').summarizePayment({ order, payment, attempts, refunds });
        if (!summary.refundBalance || summary.gatewayStatus !== 'confirmed') return { reason: 'FINANCIAL_REVIEW_REQUIRED' };
        const invoice = await lockInvoice({ models, order, payment, transaction, refunded: true,
            fullyRefunded: payment.payment_status === 'refunded', lock });
        if (!invoice || !await matchesRefundAdjustments({ sequelize, invoice, refunds, transaction, lock })) {
            return { reason: 'INVOICE_ASSOCIATION_CONFLICT' };
        }
        const [conflict] = await select(`SELECT
            EXISTS (SELECT 1 FROM gateway_payment_evidence e WHERE e.provider='payable' AND e.environment='sandbox'
                AND e.merchant_invoice_ref=? AND e.provider_order_id=? AND e.provider_transaction_id=?
                AND e.status='settled' AND e.currency='LKR' AND e.signed_status_code IN ('1',?)
                AND e.signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
                AND CAST(e.signed_amount AS DECIMAL(15,2))=?) AS settledEvidence,
            EXISTS (SELECT 1 FROM gateway_reconciliation r JOIN gateway_payment_evidence e
                ON e.provider=r.provider AND e.environment=r.environment AND e.event_digest=r.event_digest
                WHERE r.evidence_kind='payment' AND r.reason_code<>'UNMAPPED_PROVIDER_STATUS'
                AND e.provider='payable' AND e.environment='sandbox' AND e.merchant_invoice_ref=?) AS paymentConflict,
            EXISTS (SELECT 1 FROM gateway_reconciliation r JOIN gateway_refund_evidence e
                ON e.provider=r.provider AND e.environment=r.environment AND e.event_digest=r.event_digest
                WHERE r.evidence_kind='refund' AND e.provider='payable' AND e.environment='sandbox'
                AND e.provider_order_id=? AND e.status<>'reviewed') AS refundConflict`,
        [attempt.merchant_invoice_ref, attempt.provider_order_id, attempt.provider_transaction_id,
            synthetic ? '9001' : '1', payment.amount, attempt.merchant_invoice_ref, attempt.provider_order_id], transaction);
        const balance = summary.refundBalance;
        if (!Number(conflict.settledEvidence) || summary.reconciliationRequired ||
            Number(conflict.paymentConflict) || Number(conflict.refundConflict)) {
            return { balance, reason: 'FINANCIAL_REVIEW_REQUIRED' };
        }
        return { balance, reason: balance.availableAmount === '0.00' ? 'NO_REFUNDABLE_BALANCE' : null };
    }

    function project(row) {
        return {
            refundId: String(row.refund_id), state: row.state, reason: row.reason,
            requestedBy: String(row.requested_by), approvedBy: row.approved_by == null ? null : String(row.approved_by),
            requestedAt: row.requested_at, approvedAt: row.approved_at, failureCategory: row.failure_category
        };
    }

    async function context({ paymentId }) {
        const id = validId(paymentId);
        return sequelize.transaction({ isolationLevel: 'REPEATABLE READ' }, async transaction => {
            const state = await load(id, transaction, false);
            const assessment = await eligibility(state, transaction, false);
            const rows = await select(`SELECT q.*, rf.amount, rf.status, rf.refund_ref FROM gateway_refund_requests q
                JOIN gateway_refunds rf ON rf.id=q.refund_id WHERE q.payment_id=? ORDER BY q.refund_id DESC LIMIT 50`, [id], transaction);
            return { ...assessment, paymentId: id, orderReference: state.order.order_number,
                paymentReference: state.payment.payment_reference, paymentStatus: state.payment.payment_status,
                currency: 'LKR', dispatchEnabled: false, requests: rows.map(row => ({ ...project(row),
                    amount: row.amount, providerStatus: row.state === 'submitted' ? row.status : null, refundReference: row.refund_ref })) };
        });
    }

    async function audit(transaction, id, operator, action, from, to, reason) {
        await require('./auditLogService').recordAuditLog({
            userId: operator, action, module: 'payment_gateway_refunds', entityType: 'gateway_refund',
            entityId: id, oldValues: from == null ? null : { state: from },
            newValues: { state: to, reason }, transaction
        });
    }

    async function request({ paymentId, operatorId, input }) {
        const id = validId(paymentId);
        const operator = validId(operatorId);
        if (!input || Object.keys(input).length !== 4 || input.confirmed !== true ||
            !reasons.has(input.reason) || typeof input.idempotencyKey !== 'string' ||
            !uuid.test(input.idempotencyKey)) throw fault('INVALID_REFUND_REQUEST');
        const amount = exactAmount(input.amount);
        return sequelize.transaction(async transaction => {
            const state = await load(id, transaction);
            const [prior] = await select(`SELECT q.*, rf.amount FROM gateway_refund_requests q
                JOIN gateway_refunds rf ON rf.id=q.refund_id
                WHERE q.payment_id=? AND q.requested_by=? AND q.idempotency_key=? FOR UPDATE`,
            [id, operator, input.idempotencyKey], transaction);
            if (prior) {
                if (prior.amount !== amount || prior.reason !== input.reason) throw fault('REFUND_IDEMPOTENCY_CONFLICT');
                return project(prior);
            }
            const assessment = await eligibility(state, transaction, true);
            if (assessment.reason === 'NO_REFUNDABLE_BALANCE') throw fault('REFUND_EXCEEDS_BALANCE');
            if (assessment.reason) throw fault('FINANCIAL_REVIEW_REQUIRED');
            if (amountMinorUnits(amount) > amountMinorUnits(assessment.balance.availableAmount)) {
                throw fault('REFUND_EXCEEDS_BALANCE');
            }
            const refund = await require('./gatewayRefundService').createRefundReservation({
                Refund, attempt: state.attempt, refundRef: randomUUID(), amount, transaction
            });
            await query(`INSERT INTO gateway_refund_requests (refund_id,payment_id,requested_by,idempotency_key,reason,state)
                VALUES (?,?,?,?,?,'requested')`,
            [refund.id, id, operator, input.idempotencyKey, input.reason], transaction);
            await audit(transaction, refund.id, operator, 'request', null, 'requested', input.reason);
            const [row] = await select('SELECT * FROM gateway_refund_requests WHERE refund_id=?', [refund.id], transaction);
            return project(row);
        });
    }

    async function decide({ refundId, operatorId, action, confirmed }) {
        const id = validId(refundId);
        const operator = validId(operatorId);
        if (!actions.has(action) || confirmed !== true) throw fault('INVALID_REFUND_REQUEST');
        return sequelize.transaction(async transaction => {
            const [candidate] = await select('SELECT payment_id FROM gateway_refund_requests WHERE refund_id=?', [id], transaction);
            if (!candidate) throw fault('PAYMENT_UNAVAILABLE');
            const state = await load(String(candidate.payment_id), transaction);
            const [row] = await select('SELECT * FROM gateway_refund_requests WHERE refund_id=? FOR UPDATE', [id], transaction);
            const refund = state.refunds.find(value => String(value.id) === id);
            if (!row) throw fault('PAYMENT_UNAVAILABLE');
            const requester = String(row.requested_by) === operator;
            if ((action === 'withdraw') !== requester) throw fault('REFUND_OPERATOR_CONFLICT');
            const next = actionState[action];
            if (row.state === next) {
                if (action === 'approve' && String(row.approved_by) !== operator) throw fault('REFUND_STATE_CONFLICT');
                return project(row);
            }
            const allowed = {
                approve: ['requested'], reject: ['requested', 'approved'],
                withdraw: ['requested', 'approved', 'prepared'], prepare: ['approved']
            };
            if (!allowed[action].includes(row.state) || refund?.status !== 'pending' || refund.provider_refund_transaction_id != null) {
                throw fault('REFUND_STATE_CONFLICT');
            }
            if (['approve','prepare'].includes(action)) {
                const assessment = await eligibility(state, transaction, true);
                if (assessment.reason && assessment.reason !== 'NO_REFUNDABLE_BALANCE') throw fault('FINANCIAL_REVIEW_REQUIRED');
            } else {
                await refund.update({ status: 'cancelled' }, { transaction });
            }
            if (action === 'approve') {
                await query(`UPDATE gateway_refund_requests SET state=?, approved_by=?, approved_at=CURRENT_TIMESTAMP(3)
                    WHERE refund_id=?`, [next, operator, id], transaction);
            } else {
                await query('UPDATE gateway_refund_requests SET state=? WHERE refund_id=?', [next, id], transaction);
            }
            await audit(transaction, id, operator, action, row.state, next, row.reason);
            const [updated] = await select('SELECT * FROM gateway_refund_requests WHERE refund_id=?', [id], transaction);
            return project(updated);
        });
    }

    // This is an injected test capability. No HTTP route calls it.
    async function executeSynthetic({ refundId, operatorId }) {
        const id = validId(refundId);
        const operator = validId(operatorId);
        if (typeof syntheticTransport !== 'function' || !require('./gatewayReplacement').isolatedReplacementEnabled(env)) {
            throw fault('REFUND_EXECUTION_DISABLED');
        }
        await require('./gatewaySettlementService').assertDisposableDatabase(sequelize);
        const client = require('./payableService').createPayableService({ env, fetchImpl: async () => {
            throw new Error('Refund network dispatch disabled');
        } });
        const claim = await sequelize.transaction(async transaction => {
            const [candidate] = await select('SELECT payment_id FROM gateway_refund_requests WHERE refund_id=?', [id], transaction);
            if (!candidate) throw fault('PAYMENT_UNAVAILABLE');
            const state = await load(String(candidate.payment_id), transaction);
            const [row] = await select('SELECT * FROM gateway_refund_requests WHERE refund_id=? FOR UPDATE', [id], transaction);
            const refund = state.refunds.find(value => String(value.id) === id);
            if (row.state !== 'prepared' || !refund || refund.status !== 'pending' ||
                state.attempt?.provenance !== 'synthetic_test' || String(row.requested_by) === operator) {
                throw fault('REFUND_STATE_CONFLICT');
            }
            const assessment = await eligibility(state, transaction, true);
            if (assessment.reason && assessment.reason !== 'NO_REFUNDABLE_BALANCE') throw fault('FINANCIAL_REVIEW_REQUIRED');
            const payload = client.prepareRefundPayload({
                orderId: state.attempt.provider_order_id, refundAmount: refund.amount, originalAmount: state.payment.amount
            });
            await refund.update({ status: 'unknown' }, { transaction });
            await query("UPDATE gateway_refund_requests SET state='submitted',failure_category='ACCEPTANCE_UNKNOWN' WHERE refund_id=?",
                [id], transaction);
            await audit(transaction, id, operator, 'synthetic_execution_claimed', 'prepared', 'submitted', row.reason);
            return { paymentId: String(candidate.payment_id), refundRef: refund.refund_ref, payload };
        });
        let response;
        let timer;
        const controller = new AbortController();
        try {
            response = await Promise.race([
                Promise.resolve().then(() => syntheticTransport(
                    { ...claim.payload, refundRef: claim.refundRef }, { signal: controller.signal }
                )),
                new Promise(resolve => {
                    timer = setTimeout(() => {
                        resolve(null);
                        controller.abort();
                    }, 10000);
                })
            ]);
        } catch {
            return { refundId: id, status: 'unknown' };
        } finally {
            clearTimeout(timer);
        }
        if (response?.accepted !== true) return { refundId: id, status: 'unknown' };
        return sequelize.transaction(async transaction => {
            const state = await load(claim.paymentId, transaction);
            const refund = state.refunds.find(value => String(value.id) === id);
            if (refund?.status !== 'unknown') return { refundId: id, status: refund?.status };
            await refund.update({ status: 'pending' }, { transaction });
            await query('UPDATE gateway_refund_requests SET failure_category=NULL WHERE refund_id=?', [id], transaction);
            await audit(transaction, id, operator, 'synthetic_acceptance', 'submitted', 'submitted', 'acceptance_recorded');
            return { refundId: id, status: 'pending' };
        });
    }
    return { context, request, decide, executeSynthetic };
}

module.exports = { createGatewayRefundWorkflow };
