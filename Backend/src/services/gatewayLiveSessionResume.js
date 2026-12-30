'use strict';

const { payableLiveCheckoutEnabled, payableLiveSdkConfigured } = require('../config/payableLiveGate');
const { decryptIndicator } = require('./gatewaySessionCrypto');
const { amountMinorUnits } = require('../utils/paymentAmount');

// Enable only once PAYable confirms that reopening a JSDK UID cannot
// produce a second successful charge, including concurrent browser tabs.
// The configured age is a conservative resume window, NOT proof of expiry.
function resumeWindow(env, now) {
    if (env.PAYABLE_LIVE_SESSION_RESUME_ENABLED !== 'true' ||
        !payableLiveSdkConfigured(env) || !payableLiveCheckoutEnabled(env)) return null;
    const minutes = Number(env.PAYABLE_LIVE_SESSION_RESUME_MAX_MINUTES);
    const from = Date.parse(env.PAYABLE_LIVE_SESSION_RESUME_FROM || '');
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440 ||
        !Number.isFinite(from) || from > now ||
        new Date(from).toISOString() !== env.PAYABLE_LIVE_SESSION_RESUME_FROM) return null;
    return { from, maxAge: minutes * 60000 };
}

// Only returns a URL to the calling server. Never include it in status/list responses.
function existingSessionPage({ env, order, payment, attempt, outcome, now = Date.now() }) {
    const window = resumeWindow(env, now);
    if (!window || !attempt || !payment || outcome?.reconciliationRequired !== false ||
        !['awaiting_payment', 'provider_attempt_failed'].includes(outcome.gatewayStatus) ||
        order.order_type !== 'online' || order.customer_id == null ||
        order.status !== 'pending' || order.payment_status !== 'unpaid' ||
        payment.payment_method !== 'card' || payment.payment_status !== 'pending' ||
        payment.transaction_reference || attempt.provider_transaction_id || attempt.error_code ||
        String(payment.order_id) !== String(order.id) ||
        String(attempt.order_id) !== String(order.id) ||
        String(attempt.payment_id) !== String(payment.id) ||
        attempt.provider !== 'payable' || attempt.environment !== 'live' ||
        attempt.provenance !== 'live_provider' || attempt.status !== 'awaiting_payment' ||
        attempt.currency !== 'LKR') return null;

    try {
        if (amountMinorUnits(attempt.expected_amount) !== amountMinorUnits(payment.amount) ||
            amountMinorUnits(order.total_amount) !== amountMinorUnits(payment.amount)) return null;
        const created = new Date(attempt.created_at).getTime();
        if (!Number.isFinite(created) || created < window.from || created > now ||
            now - created >= window.maxAge) return null;
        if (attempt.session_expires_at != null &&
            !(new Date(attempt.session_expires_at).getTime() > now)) return null;
        const uid = attempt.provider_session_uid;
        if (typeof uid !== 'string' || !/^[A-Za-z0-9_.:-]{1,150}$/.test(uid)) return null;
        // Authentication of the saved indicator binds the UID to this exact attempt.
        decryptIndicator(attempt.provider_status_indicator, `payable:live:${attempt.id}:${uid}`, env);
        const page = new URL('https://ipgpayment.payable.lk/ipg/pro');
        page.searchParams.set('uid', uid);
        return page.href;
    } catch {
        return null;
    }
}

async function readLiveResume({ models, env, order, payment, attempts, outcome, transaction, lock = false, now = Date.now }) {
    if (!resumeWindow(env, now()) || attempts.length !== 1 ||
        outcome?.reconciliationRequired !== false ||
        !['awaiting_payment', 'provider_attempt_failed'].includes(outcome.gatewayStatus)) return null;
    await require('../config/payableLiveDatabaseIdentity')
        .verifyPayableLiveDatabaseIdentity(models.sequelize, env, transaction);
    const attempt = await models.GatewayPaymentAttempt.unscoped().findOne({
        where: { id: attempts[0].id, order_id: order.id, payment_id: payment.id },
        transaction,
        lock: lock ? transaction.LOCK.UPDATE : undefined
    });
    const paymentPage = existingSessionPage({ env, order, payment, attempt, outcome, now: now() });
    if (!paymentPage) return null;
    const continuation = await require('./gatewayContinuation').evaluateContinuation({
        models, order, payment, attempts: [attempt], transaction, lock,
        outcome: outcome.gatewayStatus, resumeExisting: true
    });
    if (continuation.action !== 'resume_existing' ||
        !existingSessionPage({ env, order, payment, attempt, outcome, now: now() })) return null;
    return { continuation, paymentPage };
}

module.exports = { existingSessionPage, readLiveResume };
