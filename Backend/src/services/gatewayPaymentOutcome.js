'use strict';

const { payableLiveSettlementEnabled } =
    require('../config/payableLiveGate');

const { amountMinorUnits } = require('../utils/paymentAmount');

const settledStates = new Set(['paid', 'partially_refunded', 'refunded']);
const unresolvedAttempts = new Set(['created', 'session_requested', 'awaiting_payment', 'unknown']);
const defaultInactivityMinutes = 30;

function isCheckoutInactive(timestamp, now, configuredMinutes) {
    if (!timestamp) return false;
    const startedAt = new Date(timestamp).getTime();
    const configured = Number(configuredMinutes);
    const minutes = Number.isInteger(configured) && configured >= 1 && configured <= 10080
        ? configured : defaultInactivityMinutes;
    return Number.isFinite(startedAt) && Number.isFinite(now) &&
        now - startedAt >= minutes * 60_000;
}

// A signed status is a candidate for processing. Settlement still validates
// provenance, associations, amounts and current state under the database locks.
function classifySignedPayment(statusCode, { sdk }) {
    if (statusCode === (sdk ? '1' : '9001')) return 'success_candidate';
    if (sdk && statusCode === '2') return 'non_success';
    return 'unmapped';
}

async function readPaymentOutcome({
    sequelize, order, payment, attempts, transaction, staging = false,
    now = Date.now, env = process.env,
    syntheticTerminalExpiry = false,
    environment = 'sandbox'
}) {
    const review = { gatewayStatus: 'needs_reconciliation', reconciliationRequired: true };
    if (!['sandbox', 'live'].includes(environment) ||
        (environment === 'live' &&
            (staging || !payableLiveSettlementEnabled(env)))) {
        return review;
    }

    if (!payment || attempts.length > 1 || order.order_type !== 'online' ||
        payment.payment_method !== 'card' ||
        String(payment.order_id) !== String(order.id)) return review;

    const hasPendingFinancialState = payment.payment_status === 'pending' &&
        order.payment_status === 'unpaid' && order.status === 'pending';

    // Creation is the last application-observed start of checkout or dispatch.
    // PAYable page activity and browser closure are outside our observation.
    const withActivity = (outcome, attempt) => {
        if (!hasPendingFinancialState || (attempt && !unresolvedAttempts.has(attempt.status))) return outcome;
        const timestamp = attempt ? attempt.created_at : order.created_at ?? order.order_date;
        return isCheckoutInactive(timestamp, now(), env.PAYABLE_CHECKOUT_INACTIVITY_MINUTES)
            ? { ...outcome, checkoutActivity: 'inactive' }
            : outcome;
    };

    let amount;
    try {
        amount = amountMinorUnits(payment.amount);
        if (amount <= 0n || amount !== amountMinorUnits(order.total_amount)) return review;
    } catch {
        return review;
    }
    if (!attempts.length) {
        return hasPendingFinancialState
            ? withActivity({ gatewayStatus: 'not_started', reconciliationRequired: false })
            : review;
    }

    const [attempt] = attempts;
    try {
        if (String(attempt.order_id) !== String(order.id) ||
            (attempt.payment_id != null && String(attempt.payment_id) !== String(payment.id)) ||
            attempt.provider !== 'payable' || attempt.environment !== environment ||
            attempt.currency !== 'LKR' || amountMinorUnits(attempt.expected_amount) !== amount ||
            (environment === 'live' &&
                attempt.provenance !== 'live_provider') ||
            (staging && !['payable_sdk_sandbox', 'payable_direct_sandbox'].includes(attempt.provenance))) return review;
    } catch {
        return review;
    }

    const confirmed = attempt.status === 'confirmed' &&
        settledStates.has(payment.payment_status) &&
        payment.payment_status === order.payment_status &&
        Boolean(attempt.provider_transaction_id) &&
        attempt.provider_transaction_id === payment.transaction_reference;
    const terminalFailure = environment === 'sandbox' && attempt.status === 'failed' &&
        attempt.error_code === 'VERIFIED_TERMINAL_FAILURE' &&
        payment.payment_status === 'failed' && order.payment_status === 'unpaid';
    const terminalCancellation = environment === 'sandbox' && attempt.status === 'cancelled' &&
        attempt.error_code === 'VERIFIED_TERMINAL_CANCELLATION' &&
        payment.payment_status === 'cancelled' && order.payment_status === 'unpaid';
    const terminalExpiry = environment === 'sandbox' && syntheticTerminalExpiry && attempt.provenance === 'synthetic_test' &&
        attempt.status === 'expired' && attempt.error_code === 'VERIFIED_TERMINAL_EXPIRY' &&
        payment.payment_status === 'failed' && order.payment_status === 'unpaid';
    const [observations] = await sequelize.query(`
        SELECT
            EXISTS (
                SELECT 1 FROM gateway_payment_evidence e
                WHERE e.provider = 'payable' AND e.environment = :environment
                  AND e.merchant_invoice_ref = :invoice
                  AND (e.signed_status_code = '1' OR (:synthetic = 1 AND e.signed_status_code = '9001'))
            ) AS successObserved,
            EXISTS (
                SELECT 1 FROM gateway_payment_evidence e
                WHERE e.provider = 'payable' AND e.environment = :environment
                  AND e.merchant_invoice_ref = :invoice AND e.signed_status_code = '2'
                  AND e.currency = 'LKR'
                  AND e.signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
                  AND CAST(e.signed_amount AS DECIMAL(15,2)) = :amount
                  AND (:providerOrder IS NULL OR e.provider_order_id = :providerOrder)
                  AND (:providerTransaction IS NULL OR e.provider_transaction_id = :providerTransaction)
            ) AS failureObserved,
            EXISTS (
                SELECT 1 FROM gateway_payment_recovery_audit a
                JOIN gateway_payment_evidence e ON e.event_digest = a.event_digest
                    AND e.provider = a.provider AND e.environment = a.environment
                WHERE :terminal = 1 AND e.provider = 'payable' AND e.environment = :environment
                  AND e.merchant_invoice_ref = :invoice AND e.signed_status_code = '2'
                  AND a.status = 'settled' AND CHAR_LENGTH(a.result_code) = 64
            ) AS terminalAudit,
            EXISTS (
                SELECT 1 FROM gateway_reconciliation r
                JOIN gateway_payment_evidence e ON e.provider = r.provider AND e.environment = r.environment
                    AND e.event_digest = r.event_digest
                WHERE r.evidence_kind = 'payment' AND e.provider = 'payable' AND e.environment = :environment
                  AND e.merchant_invoice_ref = :invoice
                  AND NOT (r.reason_code = 'UNMAPPED_PROVIDER_STATUS'
                    AND (:confirmed = 1 OR (:terminal = 1 AND EXISTS (
                        SELECT 1 FROM gateway_payment_recovery_audit a
                        WHERE a.event_digest = e.event_digest AND a.provider = e.provider
                          AND a.environment = e.environment AND a.status = 'settled'
                          AND CHAR_LENGTH(a.result_code) = 64
                    )))
                  )
            ) AS hasConflict`,
        { type: 'SELECT', replacements: {
            environment,
            invoice: attempt.merchant_invoice_ref,
            synthetic: Number(environment === 'sandbox' &&
                attempt.provenance === 'synthetic_test'),
            confirmed: Number(confirmed), terminal: Number(terminalFailure || terminalCancellation || terminalExpiry),
            amount: String(payment.amount),
            providerOrder: attempt.provider_order_id ?? null,
            providerTransaction: attempt.provider_transaction_id ?? null
        }, transaction, logging: false });

    const reconciliationRequired = Boolean(Number(observations?.hasConflict));
    // An unresolved later observation may require operator attention without
    // changing the already corroborated financial outcome shown to the customer.
    if (confirmed) return { gatewayStatus: 'confirmed', reconciliationRequired };
    if (reconciliationRequired) return withActivity(review, attempt);
    if ((terminalFailure || terminalCancellation || terminalExpiry) && Number(observations?.terminalAudit)) {
        return { gatewayStatus: terminalExpiry ? 'expired' : terminalCancellation ? 'terminal_cancellation' : 'terminal_failure',
            reconciliationRequired: false };
    }
    if (!hasPendingFinancialState) return review;
    if (Number(observations?.successObserved)) {
        return withActivity({ gatewayStatus: 'pending_verification', reconciliationRequired: false }, attempt);
    }
    if (['awaiting_payment', 'session_requested', 'unknown'].includes(attempt.status) &&
        (environment === 'sandbox' || require('../config/payableLiveGate').payableLiveSdkConfigured(env)) &&
        Number(observations?.failureObserved)) {
        return withActivity({ gatewayStatus: 'provider_attempt_failed', reconciliationRequired: false }, attempt);
    }
    return withActivity({ gatewayStatus: attempt.status, reconciliationRequired: false }, attempt);
}

module.exports = { classifySignedPayment, readPaymentOutcome };
