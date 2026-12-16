'use strict';

const { UniqueConstraintError } = require('sequelize');
const { createHash } = require('node:crypto');
const { amountMinorUnits } = require('../utils/paymentAmount');

const transitions = {
    created: ['session_requested', 'cancelled'],
    session_requested: ['awaiting_payment', 'unknown', 'failed', 'cancelled', 'expired', 'confirmed'],
    awaiting_payment: ['unknown', 'failed', 'cancelled', 'expired', 'confirmed'],
    unknown: ['awaiting_payment', 'failed', 'cancelled', 'expired', 'confirmed']
};

function reference(value, limit = 150) {
    if (typeof value !== 'string' || !value.length || value.length > limit || /[^a-zA-Z0-9_.:-]/.test(value)) {
        throw new Error('Invalid gateway reference');
    }
    return value;
}

function money(value) {
    const minor = amountMinorUnits(value);
    if (minor > 999999999999999n) throw new Error('Payment exceeds DECIMAL(15,2)');
    return String(minor / 100n) + '.' + String(minor % 100n).padStart(2, '0');
}

function bindReference(current, supplied) {
    const value = reference(supplied);
    if (current && current !== value) throw new Error('Conflicting provider reference');
    return value;
}

// Internal callers select a trusted scope once. No provider calls, status mapping or checkout side effects.
function gatewayLifecycle(models, { provider, environment, verifyTransaction }) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(reference(provider, 32)) || !['sandbox', 'live'].includes(environment)) {
        throw new Error('Invalid gateway scope');
    }
    // Only explicitly implemented gateway providers are supported.
    const providerMethods = Object.freeze({
        payable: 'card'
    });

    if (!Object.hasOwn(providerMethods, provider)) {
        throw new Error('Unsupported gateway provider');
    }

    const scope = { provider, environment };
    const { sequelize, Payment, GatewayPaymentAttempt: Attempt, GatewayRefund: Refund, GatewayWebhookEvent: Event } = models;

    async function locked(model, where, transaction) {
        const row = await model.findOne({ where, transaction, lock: transaction.LOCK.UPDATE });
        if (!row) throw new Error('Gateway record not found in scope');
        return row;
    }

    function withAttempt(id, operation) {
        return sequelize.transaction(async tx => {
            if (verifyTransaction) await verifyTransaction(tx);
            return operation(await locked(Attempt, { id, ...scope }, tx), tx);
        });
    }

    function createAttempt({ paymentId, merchantInvoiceRef }) {
        return sequelize.transaction(async transaction => {
            const payment = await locked(Payment, { id: paymentId }, transaction);
            if (
                payment.payment_method !== providerMethods[provider] ||
                !['pending', 'unpaid'].includes(payment.payment_status)
            ) {
                throw new Error('Ineligible gateway payment');
            }
            return Attempt.create({
                ...scope, payment_id: payment.id, order_id: payment.order_id,
                merchant_invoice_ref: reference(merchantInvoiceRef, 100),
                expected_amount: money(payment.amount), currency: 'LKR', status: 'created'
            }, { transaction });
        });
    }

    function updateAttempt(id, next, details, reconciled) {
        return withAttempt(id, async (attempt, transaction) => {
            if (!reconciled && (attempt.status === 'unknown' ||
                (next === 'cancelled' && attempt.status !== 'created'))) throw new Error('Outcome requires reconciliation');
            const changes = { status: next };
            if (details.providerOrderId !== undefined) {
                changes.provider_order_id = bindReference(attempt.provider_order_id, details.providerOrderId);
            }
            if (next === 'confirmed') {
                changes.provider_order_id = bindReference(
                    attempt.provider_order_id,
                    details.providerOrderId
                );

                if (details.merchantInvoiceRef !== attempt.merchant_invoice_ref ||
                    details.currency !== attempt.currency || money(details.amount) !== attempt.expected_amount) {
                    throw new Error('Reconciled payment does not match attempt');
                }
                changes.provider_transaction_id = bindReference(attempt.provider_transaction_id, details.providerTransactionId);
                if (attempt.status === 'confirmed') {
                    if (changes.provider_order_id && changes.provider_order_id !== attempt.provider_order_id) {
                        throw new Error('Conflicting confirmation');
                    }
                    return attempt;
                }
            }
            // A reconciled success after a terminal failure requires
            // explicit investigation, not automatic settlement.
            if (
                next === 'confirmed' &&
                ['failed', 'cancelled', 'expired'].includes(attempt.status)
            ) {
                throw Object.assign(
                    new Error(
                        'Late successful payment requires reconciliation'
                    ),
                    {
                        code: 'LATE_PAYMENT_RECONCILIATION_REQUIRED'
                    }
                );
            }

            if (!(reconciled && attempt.status === 'unknown' && next === 'unknown') && !transitions[attempt.status]?.includes(next)) throw new Error('Invalid payment transition');
            if (details.verifiedSessionExpiresAt !== undefined) {
                if (next !== 'awaiting_payment' || !(details.verifiedSessionExpiresAt instanceof Date) ||
                    !Number.isFinite(details.verifiedSessionExpiresAt.getTime())) throw new Error('Invalid verified expiry');
                changes.session_expires_at = details.verifiedSessionExpiresAt;
            }
            if (details.errorCode !== undefined) {
                if (!['TIMEOUT','HTTP_ERROR','NETWORK_ERROR','INVALID_RESPONSE','EXPIRED_TOKEN'].includes(details.errorCode)) {
                    throw new Error('Invalid sanitized error code');
                }
                changes.error_code = details.errorCode;
            }
            if (reconciled) changes.last_reconciled_at = new Date();
            return attempt.update(changes, { transaction });
        });
    }

    function persistDirectSession(id, session, env) {
        const { encryptIndicator, decryptIndicator } =
            require('./gatewaySessionCrypto');

        return withAttempt(id, async (attempt, transaction) => {
            attempt = await locked(
                Attempt.unscoped(),
                { id, ...scope },
                transaction
            );

            const directSandbox = environment === 'sandbox' &&
                attempt.provenance === 'payable_direct_sandbox';
            const directLive = environment === 'live' &&
                attempt.provenance === 'live_provider' &&
                require('../config/payableLiveGate').payableLiveSettlementEnabled(env);
            if (!directSandbox && !directLive) {
                throw new Error('SESSION_SCOPE_INVALID');
            }
            if (directLive) {
                await require('../config/payableLiveDatabaseIdentity')
                    .verifyPayableLiveDatabaseIdentity(sequelize, env, transaction);
            }

            const uid = reference(session.uid);
            const binding = `payable:${environment}:${attempt.id}:${uid}`;

            if (attempt.provider_session_uid ||
                attempt.provider_status_indicator) {
                if (attempt.provider_session_uid !== uid ||
                    !attempt.provider_status_indicator ||
                    decryptIndicator(
                        attempt.provider_status_indicator,
                        binding,
                        env
                    ) !== session.statusIndicator) {
                    throw new Error('SESSION_REFERENCE_CONFLICT');
                }

                if (['awaiting_payment', 'confirmed'].includes(attempt.status)) {
                    return { status: attempt.status };
                }

                throw new Error('SESSION_STATE_INVALID');
            }

            if (!['session_requested', 'confirmed'].includes(attempt.status)) {
                throw new Error('SESSION_STATE_INVALID');
            }

            const status = attempt.status === 'confirmed'
                ? 'confirmed'
                : 'awaiting_payment';

            await attempt.update({
                provider_session_uid: uid,
                provider_status_indicator: encryptIndicator(
                    session.statusIndicator, binding, env
                ),
                status
            }, { transaction });

            return { status };
        });
    }

    function advanceAttempt(id, next, details = {}) {
        if (!['session_requested', 'awaiting_payment', 'unknown', 'cancelled'].includes(next)) {
            throw new Error('Outcome requires reconciliation');
        }
        return updateAttempt(id, next, details, false);
    }

    // This boundary accepts independently reconciled internal outcomes, never a webhook payload.
    function reconcileAttempt(id, outcome, details = {}) {
        if (!['awaiting_payment','confirmed','failed','cancelled','expired','unknown'].includes(outcome)) {
            throw new Error('Invalid reconciled outcome');
        }
        return updateAttempt(id, outcome, details, true);
    }

    function requestRefund(attemptId, { refundRef, amount }) {
        return withAttempt(attemptId, async (attempt, transaction) => {
            if (attempt.status !== 'confirmed') throw new Error('Refund requires confirmed payment');
            const requested = money(amount);
            // All refund writes lock the same attempt first. Read DECIMAL strings, never a JS Number sum.
            const reserved = await Refund.findAll({ where: { attempt_id: attempt.id, status: ['pending','unknown','completed'] },
                attributes: ['amount'], transaction, lock: transaction.LOCK.UPDATE });
            const total = reserved.reduce((sum, row) => sum + amountMinorUnits(row.amount), amountMinorUnits(requested));
            if (total > amountMinorUnits(attempt.expected_amount)) throw new Error('Refund exceeds paid amount');
            return Refund.create({ ...scope, attempt_id: attempt.id, refund_ref: reference(refundRef, 100),
                amount: requested, status: 'pending' }, { transaction });
        });
    }

    function reconcileRefund(attemptId, refundRef, outcome, evidence = {}) {
        return withAttempt(attemptId, async (attempt, transaction) => {
            const refund = await locked(Refund, { attempt_id: attempt.id, refund_ref: reference(refundRef, 100), ...scope }, transaction);
            if (!['unknown','completed','failed','cancelled'].includes(outcome)) throw new Error('Invalid refund outcome');
            const changes = { status: outcome };
            if (outcome === 'completed') {
                if (money(evidence.amount) !== refund.amount || evidence.currency !== attempt.currency) throw new Error('Refund mismatch');
                changes.provider_refund_transaction_id = bindReference(refund.provider_refund_transaction_id, evidence.providerRefundTransactionId);
            }
            if (refund.status === outcome) return refund;

            if (
                outcome === 'completed' &&
                ['failed', 'cancelled'].includes(refund.status)
            ) {
                throw Object.assign(
                    new Error(
                        'Late successful refund requires reconciliation'
                    ),
                    {
                        code: 'LATE_REFUND_RECONCILIATION_REQUIRED'
                    }
                );
            }

            if (!['pending','unknown'].includes(refund.status)) throw new Error('Invalid refund transition');
            return refund.update(changes, { transaction });
        });
    }

    // A future verifier supplies only a stable authenticated event identity (or signature).
    // No body, monetary data or provider status is accepted as evidence of settlement.
    async function recordVerifiedEvent({ kind, verifiedIdentity }) {
        if (!['payment','refund'].includes(kind)) throw new Error('Invalid event kind');
        const digest = createHash('sha256').update(reference(verifiedIdentity, 512)).digest('hex');
        const where = { ...scope, event_kind: kind, event_digest: digest };
        try {
            const event = await Event.create({ ...where, status: 'needs_reconciliation' });
            return { event, created: true };
        } catch (error) {
            if (!(error instanceof UniqueConstraintError)) throw error;
            const event = await Event.findOne({ where });
            if (!event) throw error;
            return { event, created: false };
        }
    }

    function reviewEvent(eventId, { attemptId, refundRef }) {
        return withAttempt(attemptId, async (attempt, transaction) => {
            const event = await locked(Event, { id: eventId, ...scope }, transaction);
            let refundId = null;
            if (event.event_kind === 'refund') {
                const refund = await locked(Refund, { ...scope, attempt_id: attempt.id, refund_ref: reference(refundRef, 100) }, transaction);
                refundId = refund.id;
            } else if (refundRef !== undefined) throw new Error('Invalid payment event link');
            if (event.status === 'reviewed' && (event.attempt_id !== attempt.id || event.refund_id !== refundId)) {
                throw new Error('Conflicting event reconciliation');
            }
            return event.update({ status: 'reviewed', attempt_id: attempt.id, refund_id: refundId }, { transaction });
        });
    }

    return { createAttempt, persistDirectSession, advanceAttempt, reconcileAttempt, requestRefund, reconcileRefund, recordVerifiedEvent, reviewEvent };
}

module.exports = { gatewayLifecycle };
