'use strict';

const { QueryTypes } = require('sequelize');

const day = 86400000;
const colomboDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo',
    year: 'numeric', month: '2-digit', day: '2-digit' });
const sections = new Set(['overview', 'transactions', 'attempts', 'unresolved', 'reconciliation', 'notifications', 'refunds', 'audit', 'integration']);
const decisions = new Set(['acknowledged', 'investigating', 'escalated', 'review_complete']);
const reasons = new Set(['evidence_reviewed', 'provider_clarification_needed', 'finance_review_needed', 'observation_recorded']);
const sandboxTerminal = `((a.error_code='VERIFIED_TERMINAL_FAILURE' AND a.status='failed' AND p.payment_status='failed')
    OR (a.error_code='VERIFIED_TERMINAL_CANCELLATION' AND a.status='cancelled' AND p.payment_status='cancelled')
    OR (a.provenance='synthetic_test' AND a.error_code='VERIFIED_TERMINAL_EXPIRY'
        AND a.status='expired' AND p.payment_status='failed'))
    AND o.payment_status='unpaid' AND EXISTS (
        SELECT 1 FROM gateway_payment_recovery_audit recovery JOIN gateway_payment_evidence e
          ON e.provider=recovery.provider AND e.environment=recovery.environment AND e.event_digest=recovery.event_digest
        WHERE e.provider=a.provider AND e.environment=a.environment AND e.merchant_invoice_ref=a.merchant_invoice_ref
          AND e.signed_status_code='2' AND e.currency=a.currency
          AND e.signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
          AND CAST(e.signed_amount AS DECIMAL(15,2))=a.expected_amount
          AND (a.provider_order_id IS NULL OR a.provider_order_id=e.provider_order_id)
          AND (a.provider_transaction_id IS NULL OR a.provider_transaction_id=e.provider_transaction_id)
          AND recovery.status='settled' AND CHAR_LENGTH(recovery.result_code)=64)`;
const relatedAttempt = 'other.payment_id=p.id AND other.order_id=o.id';
const sandboxOrUnclassified = `(a.id IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM gateway_payment_attempts other WHERE ${relatedAttempt}))`;
const unresolved = `p.payment_status IN ('unpaid','pending','authorized','partially_paid','failed','cancelled')
    AND o.payment_status IN ('unpaid','partially_paid')`;
const notificationReview = "(n.status='failed' OR n.failure_category='acceptance_unknown' OR (n.status='processing' AND n.available_at<=CURRENT_TIMESTAMP(3)))";
const consistent = `a.status = 'confirmed' AND p.payment_status IN ('paid','refunded','partially_refunded')
    AND o.payment_status=p.payment_status AND a.provider_transaction_id=p.transaction_reference
    AND a.expected_amount=p.amount AND o.total_amount=p.amount AND a.currency='LKR'`;
const reservation = `(SELECT CASE WHEN COUNT(*)=0 THEN 'none'
    WHEN COUNT(DISTINCT stock.status)>1 THEN 'mixed' ELSE MIN(stock.status) END
    FROM order_stock_reservations stock WHERE stock.order_id=o.id)`;
const attemptsFrom = `gateway_payment_attempts a JOIN payments p ON p.id=a.payment_id AND p.order_id=a.order_id
    JOIN orders o ON o.id=a.order_id AND o.order_type='online'`;


function fault(code = 'INVALID_FILTER') {
    return Object.assign(new Error(code), { code });
}

function id(value) {
    if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value)) throw fault('INVALID_IDENTIFIER');
    return value;
}

function date(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) ||
        Number(value.slice(0, 4)) < 1000 || Number(value.slice(0, 4)) >= 9999) throw fault();
    const parsed = new Date(value + 'T00:00:00Z');
    if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) throw fault();
    return parsed;
}

function parseFilters(query, now = new Date()) {
    const keys = ['from', 'to', 'page', 'limit', 'sort', 'reference', 'paymentStatus', 'attemptStatus',
        'customer', 'provenance', 'notification', 'reconciliation', 'refundStatus', 'mode', 'age', 'inactivity', 'reservationState', 'environment'];
    if (Object.keys(query).some(key => !keys.includes(key) || typeof query[key] !== 'string')) throw fault();
    if (query.mode === 'backlog' && (query.from || query.to)) throw fault();
    const endDay = query.to ? date(query.to) : date(colomboDate.format(now));
    const until = new Date(+endDay + day);
    const start = query.from ? date(query.from) : new Date(+until - 30 * day);
    if (until <= start || until - start > 93 * day) throw fault();
    const page = query.page ?? '1';
    const limit = query.limit ?? '25';
    if (!/^[1-9]\d{0,2}$/.test(page) || !/^(?:[1-9]|[1-4]\d|50)$/.test(limit) ||
        (Number(page) - 1) * Number(limit) > 5000) throw fault();
    const choices = {
        mode: ['backlog', 'history'], age: ['under_day', 'days_1_7', 'days_8_30', 'days_31_90', 'over_90_days'],
        inactivity: ['inactive', 'recent'], reservationState: ['none', 'reserved', 'released', 'consumed', 'mixed'],
        environment: ['sandbox', 'live', 'unclassified'],
        refundStatus: ['pending', 'unknown', 'completed', 'failed', 'cancelled'],
        sort: ['newest', 'oldest'],
        paymentStatus: ['unpaid', 'pending', 'authorized', 'partially_paid', 'paid', 'failed', 'cancelled', 'refunded', 'partially_refunded'],
        attemptStatus: ['not_started', 'created', 'session_requested', 'awaiting_payment', 'confirmed', 'unknown', 'failed', 'cancelled', 'expired'],
        customer: ['registered', 'guest'],
        provenance: ['legacy_unknown', 'payable_sdk_sandbox', 'payable_direct_sandbox', 'synthetic_test', 'live_provider', 'unclassified'],
        notification: ['pending', 'sent', 'processing', 'retry_scheduled', 'exhausted', 'acceptance_unknown',
            'recipient_invalid', 'recipient_changed', 'recipient_rejected', 'reconciliation_required', 'render_failed', 'document_unavailable'],
        reconciliation: ['required', 'clear']
    };
    for (const [key, allowed] of Object.entries(choices)) {
        if (query[key] && !allowed.includes(query[key])) throw fault();
    }
    if (query.reference && !/^[a-zA-Z0-9_.:-]{1,100}$/.test(query.reference)) throw fault();
    return { ...query, start: start.toISOString().slice(0, 10), until: until.toISOString().slice(0, 10),
        page: Number(page), limit: Number(limit), offset: (Number(page) - 1) * Number(limit),
        direction: query.sort === 'oldest' ||
            (query.mode === 'backlog' && !query.sort)
            ? 'ASC' : 'DESC' };
}

function addFilters(filters, conditions, conflict) {
    if (filters.reference) conditions.push('(o.order_number=:reference OR p.payment_reference=:reference OR a.merchant_invoice_ref=:reference)');
    if (filters.paymentStatus) conditions.push('p.payment_status=:paymentStatus');
    if (filters.attemptStatus) conditions.push("COALESCE(a.status,'not_started')=:attemptStatus");
    if (filters.customer) conditions.push(filters.customer === 'registered' ? 'o.customer_id IS NOT NULL' : 'o.customer_id IS NULL');
    if (filters.provenance) conditions.push("COALESCE(a.provenance,'unclassified')=:provenance");
    if (filters.reconciliation) conditions.push(filters.reconciliation === 'required' ? conflict : 'NOT ' + conflict);
    if (filters.notification) {
        const notification = filters.notification;
        if (['pending', 'sent', 'processing'].includes(notification)) conditions.push('n.status=:notification');
        else if (notification === 'retry_scheduled') conditions.push("n.status='pending' AND n.attempts>0");
        else if (notification === 'exhausted') {
            conditions.push("n.status='failed' AND n.attempts>0 AND n.failure_category IN ('not_accepted','preparation_failed','render_failed','document_unavailable','retry_exhausted')");
        } else conditions.push('n.failure_category=:notification');
    }
}

function integrationStatus(env) {
    const host = value => {
        try {
            const url = new URL(value);
            return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.origin : null;
        } catch { return null; }
    };
    return {
        application: ['test', 'development', 'staging', 'production'].includes(env.APP_ENV || env.NODE_ENV)
            ? env.APP_ENV || env.NODE_ENV : 'unspecified',
        environment: ['sandbox', 'live'].includes(env.PAYABLE_ENVIRONMENT) ? env.PAYABLE_ENVIRONMENT : 'unspecified',
        transport: require('../config/payableTransport').payableTransport(env) || 'invalid',
        applicationEnabled: env.PAYABLE_ENABLED === 'true' && env.PAYABLE_APPLICATION_ENABLED === 'true',
        sandboxCheckoutFlag: env.PAYABLE_SANDBOX_CHECKOUT_ENABLED === 'true',
        sandboxSettlementFlag: env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED === 'true',
        livePaymentFlag: env.PAYABLE_LIVE_ENABLED === 'true',
        liveCheckoutConfigured: require('../config/payableLiveGate').payableLiveCheckoutEnabled(env),
        liveSettlementConfigured: require('../config/payableLiveGate').payableLiveSettlementEnabled(env),
        liveOutboxConfigured: require('../config/payableLiveGate').payableLiveOutboxEnabled(env),
        merchantCredentialsPresent: Boolean(env.PAYABLE_MERCHANT_KEY && env.PAYABLE_MERCHANT_TOKEN),
        businessCredentialsPresent: Boolean(env.PAYABLE_BUSINESS_KEY && env.PAYABLE_BUSINESS_TOKEN),
        returnOrigin: host(env.PAYABLE_RETURN_URL), webhookOrigin: host(env.PAYABLE_WEBHOOK_URL),
        workerRegistered: false, externalTransportRegistered: false, authoritativeInquiryAvailable: false
    };
}

function createGatewayOperations({ models, env }) {
    const { sequelize } = models;
    const live = env.NODE_ENV === 'production' &&
        !require('../config/stagingEnvironment').requiresStagingProtection(env);
    const environment = live ? 'live' : 'sandbox';
    const scope = `a.provider = 'payable' AND a.environment = '${environment}'`;
    const terminal = live ? 'FALSE' : sandboxTerminal;
    const unresolvedBacklog = `(${unresolved}) AND NOT COALESCE((${terminal}),FALSE)`;
    const provenance = live ? "a.provenance='live_provider'"
        : "a.provenance IN ('payable_sdk_sandbox','payable_direct_sandbox')";
    const synthetic = live ? 'FALSE' : "a.provenance='synthetic_test'";
    const reasonScope = live ? '' : "AND r.reason_code<>'UNMAPPED_PROVIDER_STATUS'";
    const confirmed = live ? `(${consistent}) AND ${provenance}
        AND a.provider_order_id IS NOT NULL
        AND a.provider_transaction_id IS NOT NULL
        AND (SELECT COUNT(*) FROM gateway_payment_attempts other
            WHERE other.payment_id=p.id OR other.order_id=o.id)=1
        AND EXISTS (SELECT 1 FROM gateway_payment_evidence e
            WHERE e.provider=a.provider AND e.environment=a.environment
            AND BINARY e.merchant_invoice_ref=BINARY a.merchant_invoice_ref
            AND BINARY e.provider_order_id=BINARY a.provider_order_id
            AND BINARY e.provider_transaction_id=BINARY a.provider_transaction_id
            AND e.status='settled' AND e.signed_status_code='1' AND e.currency=a.currency
            AND e.signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
            AND CAST(e.signed_amount AS DECIMAL(15,2))=a.expected_amount)` : consistent;
    const reconciliation = `EXISTS (SELECT 1 FROM gateway_payment_evidence e JOIN gateway_reconciliation r
        ON r.event_digest=e.event_digest AND r.provider=e.provider AND r.environment=e.environment
        WHERE r.evidence_kind='payment' ${reasonScope}
          AND e.provider=a.provider AND e.environment=a.environment AND e.merchant_invoice_ref=a.merchant_invoice_ref)`;
    const paymentReconciliation = `EXISTS (SELECT 1 FROM gateway_payment_attempts previous
        JOIN gateway_payment_evidence e ON e.provider=previous.provider AND e.environment=previous.environment
          AND e.merchant_invoice_ref=previous.merchant_invoice_ref
        JOIN gateway_reconciliation r ON r.event_digest=e.event_digest AND r.provider=e.provider AND r.environment=e.environment
        WHERE previous.payment_id=p.id AND previous.order_id=o.id AND previous.provider='payable'
          AND previous.environment='${environment}' AND r.evidence_kind='payment' ${reasonScope})`;
    const transactionFrom = `payments p JOIN orders o ON o.id=p.order_id AND o.order_type='online'
        LEFT JOIN gateway_payment_attempts a ON a.id=(
            SELECT MAX(a2.id) FROM gateway_payment_attempts a2
            WHERE a2.payment_id=p.id AND a2.order_id=o.id AND a2.provider='payable' AND a2.environment='${environment}')`;
    const verify = transaction => require('../config/payableLiveDatabaseIdentity')
        .verifyPayableLiveDatabaseIdentity(sequelize, env, transaction);
    const select = async (sql, replacements, transaction) => {
        if (live && !transaction) {
            return sequelize.transaction(tx => select(sql, replacements, tx));
        }
        if (live) await verify(transaction);
        return sequelize.query(sql, {
            type: QueryTypes.SELECT, replacements, transaction, logging: false
        });
    };
    const scopedOrUnclassified = live ? `(a.id IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM gateway_payment_attempts other
        WHERE other.payment_id=p.id OR other.order_id=o.id))` : sandboxOrUnclassified;
    const inactivity = Number(env.PAYABLE_CHECKOUT_INACTIVITY_MINUTES);
    const inactiveMinutes = Number.isInteger(inactivity) && inactivity >= 1 && inactivity <= 10080 ? inactivity : 30;
    const checkoutAge = 'GREATEST(0,TIMESTAMPDIFF(MINUTE,o.created_at,CURRENT_TIMESTAMP(3)))';
    const held = "EXISTS (SELECT 1 FROM order_stock_reservations stock WHERE stock.order_id=o.id AND stock.status='reserved')";
    const sdkValue = `${provenance} AND a.currency='LKR' AND p.amount>0
        AND a.expected_amount=p.amount AND o.total_amount=p.amount
        AND (SELECT COUNT(*) FROM gateway_payment_attempts other WHERE other.payment_id=p.id OR other.order_id=o.id)=1`;
    const inactive = "COALESCE(a.created_at,o.created_at) <= TIMESTAMPADD(MINUTE,0 - :inactiveMinutes,CURRENT_TIMESTAMP(3))";
    const dayRange = field => `${field} >= :start AND ${field} < :until`;
    const outbox = 'LEFT JOIN gateway_payment_outbox n ON n.payment_id=p.id';
    const viewFields = `CAST(o.id AS CHAR) orderId, CAST(p.id AS CHAR) paymentId,
        CAST(a.id AS CHAR) attemptId, o.order_number orderReference, p.payment_reference paymentReference,
        'card' paymentMethod, p.amount, 'LKR' currency, p.payment_status paymentStatus, o.payment_status orderPaymentStatus,
        IF(o.customer_id IS NULL,'guest','registered') customer, COALESCE(a.status,'not_started') attemptStatus,
        a.merchant_invoice_ref merchantReference, COALESCE(a.provenance,'unclassified') provenance,
        COALESCE(a.environment,'unclassified') environment, a.created_at initiatedAt, o.created_at checkoutAt,
        ${checkoutAge} ageMinutes,
        CASE WHEN ${confirmed} THEN p.payment_date END settledAt,
        CASE WHEN ${unresolvedBacklog} AND ${inactive} THEN 1 ELSE 0 END inactive,
        CASE WHEN ${unresolvedBacklog} THEN 1 ELSE 0 END unresolved,
        CASE WHEN ${terminal} THEN a.error_code END terminalOutcome,
        CASE WHEN ${paymentReconciliation} THEN 1 ELSE 0 END reconciliationRequired,
        n.status notificationStatus, ${reservation} reservationState`;
    const notificationFields = `'card_payment_confirmed' eventType,
        CASE WHEN o.customer_email LIKE '%@%' THEN CONCAT(LEFT(o.customer_email,1),'***@***') END maskedRecipient,
        n.attempts deliveryAttempts, n.last_attempt_at lastAttemptAt, n.sent_at acceptedAt,
        CASE WHEN n.status='pending' THEN n.available_at END nextRetryAt,
        CASE WHEN n.status='processing' THEN n.available_at END leaseExpiresAt,
        n.failure_category failureCategory, RIGHT(n.acceptance_reference,4) acceptanceSuffix`;
    const activity = `a.error_code dispatcherCode,
        EXISTS (SELECT 1 FROM gateway_payment_evidence e WHERE e.provider=a.provider AND e.environment=a.environment
            AND e.merchant_invoice_ref=a.merchant_invoice_ref AND e.signed_status_code='2' AND ${live ? 'FALSE' : 'TRUE'}
            AND e.currency=a.currency AND e.signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
            AND CAST(e.signed_amount AS DECIMAL(15,2))=a.expected_amount
            AND (a.provider_order_id IS NULL OR a.provider_order_id=e.provider_order_id)
            AND (a.provider_transaction_id IS NULL OR a.provider_transaction_id=e.provider_transaction_id)) signedDecline`;
    const page = (rows, params) => ({ rows: rows.slice(0, params.limit), page: params.page, limit: params.limit,
        reportingScope: environment, hasMore: rows.length > params.limit && params.offset + params.limit <= 5000 });

    const caseFrom = `gateway_reconciliation r
        LEFT JOIN gateway_payment_evidence e ON r.evidence_kind='payment' AND e.provider=r.provider
            AND e.environment=r.environment AND e.event_digest=r.event_digest
        LEFT JOIN gateway_refund_evidence re ON r.evidence_kind='refund' AND re.provider=r.provider
            AND re.environment=r.environment AND re.event_digest=r.event_digest`;
    const caseScope = `r.provider='payable' AND r.environment='${environment}'
        AND ((e.id IS NOT NULL ${reasonScope}) OR re.id IS NOT NULL)`;
    const refundFields = `CAST(rf.id AS CHAR) id,
        CAST(a.id AS CHAR) attemptId,
        CAST(p.id AS CHAR) paymentId,
        CAST(o.id AS CHAR) orderId,
        o.order_number orderReference,
        p.payment_reference paymentReference,
        rf.refund_ref refundReference,
        rf.amount refundAmount,
        rf.status refundStatus,
        a.expected_amount originalAmount,
        a.currency,
        p.payment_status paymentStatus,
        rf.provider_refund_transaction_id providerRefundReference,
        rf.created_at createdAt,
        rf.updated_at updatedAt`;

    const refundFrom = `gateway_refunds rf
        JOIN gateway_payment_attempts a
          ON a.id=rf.attempt_id
          AND a.provider=rf.provider
          AND a.environment=rf.environment
        JOIN payments p ON p.id=a.payment_id
          AND p.order_id=a.order_id
        JOIN orders o ON o.id=a.order_id
          AND o.order_type='online'`;

    const refundScope = `${scope}
        AND p.payment_method='card'
        AND a.currency='LKR'`;

    const refundBalanceFields = `
        COALESCE((SELECT SUM(x.amount)
          FROM gateway_refunds x
          WHERE x.attempt_id=a.id
            AND x.provider=a.provider
            AND x.environment=a.environment
            AND x.status='completed'),0) completedAmount,
        COALESCE((SELECT SUM(x.amount)
          FROM gateway_refunds x
          WHERE x.attempt_id=a.id
            AND x.provider=a.provider
            AND x.environment=a.environment
            AND x.status IN ('pending','unknown')),0) reservedAmount,
        CASE WHEN ${confirmed}
          AND a.expected_amount > 0
          AND (SELECT COUNT(*)
               FROM gateway_payment_attempts other
               WHERE other.payment_id=p.id
                  OR other.order_id=o.id)=1
          AND NOT EXISTS (
            SELECT 1 FROM gateway_refunds x
            WHERE x.attempt_id=a.id
              AND (
                x.provider<>a.provider
                OR x.environment<>a.environment
                OR x.amount<=0
                OR (x.status='completed' AND
                    (x.provider_refund_transaction_id IS NULL
                     OR TRIM(x.provider_refund_transaction_id)=''))
              )
          )
          AND COALESCE((
            SELECT SUM(x.amount)
            FROM gateway_refunds x
            WHERE x.attempt_id=a.id
              AND x.status IN ('pending','unknown','completed')
          ),0)<=a.expected_amount
          AND p.payment_status=(
            SELECT CASE
              WHEN COALESCE(SUM(x.amount),0)=0 THEN 'paid'
              WHEN SUM(x.amount)=a.expected_amount THEN 'refunded'
              ELSE 'partially_refunded'
            END
            FROM gateway_refunds x
            WHERE x.attempt_id=a.id
              AND x.status='completed'
          )
        THEN
          a.expected_amount - COALESCE((
            SELECT SUM(x.amount)
            FROM gateway_refunds x
            WHERE x.attempt_id=a.id
              AND x.provider=a.provider
              AND x.environment=a.environment
              AND x.status IN ('pending','unknown','completed')
          ),0)
        END remainingAmount`;

    async function list(section, raw) {
        if (!sections.has(section)) throw fault('PAYMENT_UNAVAILABLE');
        const f = parseFilters(raw);
        const params = { ...f, inactiveMinutes, fetch: f.limit + 1 };
        const operational = ['unresolved', 'reconciliation', 'notifications', 'refunds'].includes(section);
        if ((f.mode && !operational) || (section !== 'unresolved' && (f.age || f.inactivity || f.reservationState || f.environment)) ||
            (section !== 'refunds' && f.refundStatus)) throw fault();
        const backlog = f.mode === 'backlog';

        if (section === 'refunds') {
            const allowed = [
                'from', 'to', 'page', 'limit',
                'sort', 'reference', 'refundStatus', 'mode'
            ];

            if (Object.keys(raw).some(key => !allowed.includes(key))) {
                throw fault();
            }

            const conditions = [
                refundScope,
                backlog ? "rf.status IN ('pending','unknown')" : dayRange('rf.created_at')
            ];

            if (f.refundStatus) {
                conditions.push('rf.status=:refundStatus');
            }

            if (f.reference) {
                conditions.push(`(
                    o.order_number=:reference
                    OR p.payment_reference=:reference
                    OR a.merchant_invoice_ref=:reference
                    OR rf.refund_ref=:reference
                )`);
            }

            return page(await select(`
                SELECT ${refundFields}, ${refundBalanceFields}
                FROM ${refundFrom}
                WHERE ${conditions.join(' AND ')}
                ORDER BY rf.created_at ${f.direction},
                    rf.id ${f.direction}
                LIMIT :fetch OFFSET :offset
            `, params), f);
        }

        if (section === 'integration') {
            if (live) await sequelize.transaction(verify);
            return { ...integrationStatus(env), reportingScope: environment };
        }
        if (section === 'overview') {
            const [attempts] = await select(`SELECT COUNT(*) attempts, COUNT(DISTINCT a.order_id) attemptedOrders,
                COALESCE(SUM((${terminal}) AND a.error_code='VERIFIED_TERMINAL_FAILURE'),0) verifiedFailures,
                COALESCE(SUM((${terminal}) AND a.error_code='VERIFIED_TERMINAL_CANCELLATION'),0) verifiedCancellations,
                COALESCE(SUM(EXISTS (SELECT 1 FROM gateway_payment_evidence e WHERE e.provider=a.provider
                    AND e.environment=a.environment AND e.merchant_invoice_ref=a.merchant_invoice_ref
                    AND e.signed_status_code='2' AND e.currency=a.currency AND ${live ? 'FALSE' : 'TRUE'}
                    AND e.signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
                    AND CAST(e.signed_amount AS DECIMAL(15,2))=a.expected_amount
                    AND (a.provider_order_id IS NULL OR a.provider_order_id=e.provider_order_id)
                    AND (a.provider_transaction_id IS NULL OR a.provider_transaction_id=e.provider_transaction_id))),0) signedDeclines
                FROM ${attemptsFrom} WHERE ${scope} AND p.payment_method='card' AND ${dayRange('a.created_at')}`, params);
            const [settled] = await select(`SELECT
                COUNT(CASE WHEN ${provenance} THEN 1 END) settledPayments,
                COALESCE(SUM(CASE WHEN ${provenance} THEN p.amount END),0) settledValue,
                COUNT(CASE WHEN ${synthetic} THEN 1 END) syntheticSettledPayments,
                COALESCE(SUM(CASE WHEN ${synthetic} THEN p.amount END),0) syntheticSettledValue
                FROM ${transactionFrom}
                WHERE p.payment_method='card' AND ${dayRange('p.payment_date')} AND ${confirmed}
                  AND NOT EXISTS (SELECT 1 FROM gateway_payment_attempts other
                    WHERE ${relatedAttempt} AND other.id<>a.id
                      AND (other.provider<>a.provider OR other.environment<>a.environment OR other.provenance<>a.provenance))`, params);
            const [operations] = await select(`SELECT COUNT(*) unresolvedPayments,
                COALESCE(SUM(${inactive}),0) inactivePayments,
                MAX(${checkoutAge}) oldestUnresolvedMinutes,
                COALESCE(SUM(${held}),0) heldInventoryPayments,
                COALESCE(SUM(CASE WHEN ${sdkValue} THEN p.amount ELSE 0 END),0) unresolvedSdkValue,
                COALESCE(SUM(NOT COALESCE((${sdkValue}),FALSE)),0) excludedValuePayments
                FROM ${transactionFrom}
                WHERE p.payment_method='card' AND ${scopedOrUnclassified} AND ${unresolvedBacklog}`, params);
            const [notifications] = await select(`SELECT COUNT(*) deliveryFailures,
                COALESCE(SUM(n.failure_category='acceptance_unknown'),0) ambiguousDeliveries
                FROM ${transactionFrom} JOIN gateway_payment_outbox n ON n.payment_id=p.id
                WHERE p.payment_method='card' AND ${scopedOrUnclassified} AND ${notificationReview}`, params);
            const [refunds] = await select(`SELECT COUNT(*) pendingRefunds FROM ${refundFrom}
                WHERE ${refundScope} AND rf.status IN ('pending','unknown')`, params);
            const [cases] = await select(`SELECT COUNT(*) reconciliationCases FROM ${caseFrom}
                WHERE ${caseScope}`, params);
            return { ...attempts, ...settled, ...operations, ...notifications, ...refunds, ...cases, ...integrationStatus(env), reportingScope: environment };
        }
        if (section === 'audit') {
            return page(await select(`SELECT * FROM (
                SELECT CONCAT('review-',id) id, CAST(user_id AS CHAR) operatorId,
                    CONVERT(action USING utf8mb4) COLLATE utf8mb4_bin action,
                    CONVERT(entity_id USING utf8mb4) COLLATE utf8mb4_bin caseId,
                    CONVERT(JSON_UNQUOTE(JSON_EXTRACT(new_values,'$.reason')) USING utf8mb4) COLLATE utf8mb4_bin reason,
                    NULL paymentId, created_at occurredAt
                FROM audit_logs WHERE module='payment_gateway_operations' AND ${dayRange('created_at')}
                    ${live ? `AND entity_type='gateway_reconciliation' AND EXISTS (
                        SELECT 1 FROM gateway_reconciliation r WHERE r.provider='payable'
                        AND r.environment='live' AND audit_logs.entity_id=CAST(r.id AS CHAR CHARACTER SET ascii))` : ''}
                UNION ALL
                SELECT CONCAT('attempt-',a.id), NULL, 'attempt_created', NULL, NULL, CAST(a.payment_id AS CHAR), a.created_at
                FROM gateway_payment_attempts a WHERE ${scope} AND ${dayRange('a.created_at')}
                UNION ALL
                SELECT CONCAT('evidence-',e.id), NULL, 'verified_evidence_recorded', NULL, NULL, CAST(a.payment_id AS CHAR), e.created_at
                FROM gateway_payment_evidence e LEFT JOIN gateway_payment_attempts a ON a.provider=e.provider
                    AND a.environment=e.environment AND a.merchant_invoice_ref=e.merchant_invoice_ref
                WHERE e.provider='payable' AND e.environment='${environment}' AND ${dayRange('e.created_at')}
                UNION ALL
                SELECT CONCAT('settled-',a.id), NULL, 'payment_settled', NULL, NULL, CAST(p.id AS CHAR), p.payment_date
                FROM ${attemptsFrom} WHERE ${scope} AND p.payment_method='card' AND ${confirmed} AND ${dayRange('p.payment_date')}
                UNION ALL
                SELECT CONCAT('recovery-',recovery.id), CAST(recovery.admin_id AS CHAR), 'recovery_recorded',
                    NULL, NULL, CAST(a.payment_id AS CHAR), recovery.created_at
                FROM gateway_payment_recovery_audit recovery JOIN gateway_payment_evidence e
                    ON e.provider=recovery.provider AND e.environment=recovery.environment AND e.event_digest=recovery.event_digest
                LEFT JOIN gateway_payment_attempts a ON a.provider=e.provider AND a.environment=e.environment
                    AND a.merchant_invoice_ref=e.merchant_invoice_ref
                WHERE recovery.provider='payable' AND recovery.environment='${environment}' AND ${dayRange('recovery.created_at')}
                UNION ALL
                SELECT CONCAT('conflict-',r.id), NULL, 'reconciliation_detected', CAST(r.id AS CHAR),
                    r.reason_code, CAST(a.payment_id AS CHAR), r.created_at
                FROM gateway_reconciliation r JOIN gateway_payment_evidence e
                    ON e.provider=r.provider AND e.environment=r.environment AND e.event_digest=r.event_digest
                LEFT JOIN gateway_payment_attempts a ON a.provider=e.provider AND a.environment=e.environment
                    AND a.merchant_invoice_ref=e.merchant_invoice_ref
                WHERE r.provider='payable' AND r.environment='${environment}' AND r.evidence_kind='payment'
                    ${reasonScope} AND ${dayRange('r.created_at')}
                UNION ALL
                SELECT CONCAT('notification-',n.payment_id), NULL,
                    CASE WHEN n.status='sent' THEN 'notification_accepted' ELSE 'latest_notification_attempt' END,
                    NULL, n.failure_category, CAST(n.payment_id AS CHAR), COALESCE(n.sent_at,n.last_attempt_at)
                FROM gateway_payment_outbox n JOIN payments p ON p.id=n.payment_id
                WHERE p.payment_method='card' AND ${dayRange('COALESCE(n.sent_at,n.last_attempt_at)')}
                    ${live ? `AND EXISTS (SELECT 1 FROM gateway_payment_attempts a
                        WHERE a.payment_id=p.id AND a.order_id=p.order_id AND ${scope})` : ''}
            ) gateway_timeline ORDER BY occurredAt ${f.direction}, id ${f.direction} LIMIT :fetch OFFSET :offset`, params), f);
        }
        if (section === 'reconciliation') {
            const filters = [caseScope];
            if (!backlog) filters.push(dayRange('r.created_at'));
            addFilters(f, filters, reconciliation);
            return page(await select(`SELECT CAST(r.id AS CHAR) id, r.evidence_kind caseKind, r.reason_code reason, r.created_at detectedAt,
                r.last_seen_at lastSeenAt, e.signed_amount observedAmount, e.currency observedCurrency,
                a.expected_amount expectedAmount, a.merchant_invoice_ref merchantReference,
                CAST(o.id AS CHAR) orderId, o.order_number orderReference, CAST(p.id AS CHAR) paymentId,
                CAST(a.id AS CHAR) attemptId, p.payment_status paymentStatus, ${reservation} reservationState,
                (SELECT log.action FROM audit_logs log WHERE log.module='payment_gateway_operations'
                   AND log.entity_type='gateway_reconciliation' AND log.entity_id=CAST(r.id AS CHAR CHARACTER SET ascii)
                   AND log.action IN ('acknowledged','investigating','escalated','review_complete')
                   ORDER BY log.id DESC LIMIT 1) reviewStatus,
                (SELECT CASE WHEN owner.action='case_claimed'
                    THEN CAST(owner.user_id AS CHAR) ELSE NULL END
                    FROM audit_logs owner
                    WHERE owner.module='payment_gateway_operations'
                    AND owner.entity_type='gateway_reconciliation'
                    AND owner.entity_id=CAST(r.id AS CHAR CHARACTER SET ascii)
                    AND owner.action IN ('case_claimed','case_released')
                    ORDER BY owner.id DESC LIMIT 1) assignedOperatorId
                FROM ${caseFrom}
                LEFT JOIN gateway_payment_attempts a ON a.id=COALESCE(
                    (SELECT candidate.id FROM gateway_payment_attempts candidate WHERE candidate.provider=e.provider
                        AND candidate.environment=e.environment AND candidate.merchant_invoice_ref=e.merchant_invoice_ref),
                    (SELECT candidate.id FROM gateway_payment_attempts candidate WHERE candidate.provider=re.provider
                        AND candidate.environment=re.environment AND candidate.provider_order_id=re.provider_order_id))
                LEFT JOIN payments p ON p.id=a.payment_id AND p.order_id=a.order_id
                LEFT JOIN orders o ON o.id=p.order_id AND o.order_type='online' ${outbox}
                WHERE ${filters.join(' AND ')}
                ORDER BY r.created_at ${f.direction}, r.id ${f.direction} LIMIT :fetch OFFSET :offset`, params), f);
        }
        const isAttempts = section === 'attempts';
        const basis = isAttempts ? 'a.created_at' : section === 'notifications'
            ? 'COALESCE(n.sent_at,n.last_attempt_at,o.created_at)' : 'o.created_at';
        const conditions = ["p.payment_method='card'"];
        if (!backlog) conditions.push(dayRange(basis));
        if (isAttempts) conditions.push(scope);
        if (live && !isAttempts) conditions.push(scopedOrUnclassified);
        if (section === 'unresolved') {
            conditions.push(unresolvedBacklog, scopedOrUnclassified);
            if (f.inactivity) conditions.push(f.inactivity === 'inactive' ? inactive : 'NOT (' + inactive + ')');
            if (f.reservationState) conditions.push(reservation + ' = :reservationState');
            if (f.environment) conditions.push("COALESCE(a.environment,'unclassified') = :environment");
            const ageRanges = { under_day: [0, 1], days_1_7: [1, 8], days_8_30: [8, 31],
                days_31_90: [31, 91], over_90_days: [91, null] };
            if (f.age) {
                const [minimum, maximum] = ageRanges[f.age];
                conditions.push(`${checkoutAge} >= ${minimum * 1440}`);
                if (maximum !== null) conditions.push(`${checkoutAge} < ${maximum * 1440}`);
            }
        }
        if (section === 'notifications') {
            conditions.push('n.payment_id IS NOT NULL');
            conditions.push(scopedOrUnclassified);
            if (backlog) conditions.push(notificationReview);
        }
        const direction = backlog && !f.sort ? 'ASC' : f.direction;
        if (section === 'unresolved' && f.reference) {
            conditions.push(`(o.order_number=:reference OR p.payment_reference=:reference OR EXISTS (
                SELECT 1 FROM gateway_payment_attempts other WHERE ${relatedAttempt}
                    AND other.provider='payable' AND other.environment='${environment}' AND other.merchant_invoice_ref=:reference))`);
            addFilters({ ...f, reference: null }, conditions, paymentReconciliation);
        } else {
            addFilters(f, conditions, isAttempts ? reconciliation : paymentReconciliation);
        }
        return page(await select(`SELECT ${viewFields}, ${activity}${section === 'notifications' ? ', ' + notificationFields : ''}
            FROM ${isAttempts ? attemptsFrom : transactionFrom} ${outbox} WHERE ${conditions.join(' AND ')}
            ORDER BY ${basis} ${direction}, ${isAttempts ? 'a' : 'p'}.id ${direction} LIMIT :fetch OFFSET :offset`, params), f);
    }

    async function detail(paymentId) {
        const params = { id: id(paymentId), inactiveMinutes };
        const [summary] = await select(`SELECT ${viewFields}, ${notificationFields}
            FROM ${transactionFrom} ${outbox} WHERE p.id=:id AND p.payment_method='card'
                ${live ? 'AND ' + scopedOrUnclassified : ''}`, params);
        if (!summary) throw fault('PAYMENT_UNAVAILABLE');
        const [attempts, invoices, evidence, reviews, recoveries] = await Promise.all([
            select(`SELECT CAST(a.id AS CHAR) id, a.status, a.provenance, a.expected_amount expectedAmount,
                a.merchant_invoice_ref merchantReference, a.provider_order_id providerOrderReference,
                a.provider_transaction_id providerTransactionReference, a.created_at createdAt, a.updated_at updatedAt,
                ${activity} FROM gateway_payment_attempts a WHERE a.payment_id=:id AND a.order_id=:orderId AND ${scope}
                ORDER BY a.id DESC LIMIT 50`, { ...params, orderId: summary.orderId }),
            select(`SELECT CAST(id AS CHAR) id, invoice_number reference, total_amount total,
                balance_amount balance, status FROM invoices WHERE order_id=:orderId ORDER BY id DESC LIMIT 10`,
                { orderId: summary.orderId }),
            select(`SELECT CAST(e.id AS CHAR) id, e.signed_status_code providerStatus, e.signed_amount amount,
                e.currency, e.status, e.created_at createdAt
                FROM gateway_payment_evidence e JOIN gateway_payment_attempts a ON a.provider=e.provider
                    AND a.environment=e.environment AND a.merchant_invoice_ref=e.merchant_invoice_ref
                WHERE a.payment_id=:id AND a.order_id=:orderId AND ${scope} ORDER BY e.id DESC LIMIT 50`,
                { ...params, orderId: summary.orderId }),
            select(`SELECT CAST(log.id AS CHAR) id, CAST(log.user_id AS CHAR) operatorId, log.action,
                log.entity_id caseId, JSON_UNQUOTE(JSON_EXTRACT(log.new_values,'$.reason')) reason, log.created_at occurredAt
                FROM audit_logs log JOIN gateway_reconciliation r ON log.entity_id=CAST(r.id AS CHAR CHARACTER SET ascii)
                JOIN gateway_payment_evidence e ON e.provider=r.provider AND e.environment=r.environment AND e.event_digest=r.event_digest
                JOIN gateway_payment_attempts a ON a.provider=e.provider AND a.environment=e.environment
                    AND a.merchant_invoice_ref=e.merchant_invoice_ref
                WHERE log.module='payment_gateway_operations' AND log.entity_type='gateway_reconciliation'
                    AND r.evidence_kind='payment' AND a.payment_id=:id AND a.order_id=:orderId AND ${scope}
                ORDER BY log.id DESC LIMIT 50`, { ...params, orderId: summary.orderId }),
            select(`SELECT CAST(recovery.id AS CHAR) id, CAST(recovery.admin_id AS CHAR) operatorId,
                recovery.status, recovery.created_at occurredAt
                FROM gateway_payment_recovery_audit recovery JOIN gateway_payment_evidence e
                    ON recovery.provider=e.provider AND recovery.environment=e.environment AND recovery.event_digest=e.event_digest
                JOIN gateway_payment_attempts a ON a.provider=e.provider AND a.environment=e.environment
                    AND a.merchant_invoice_ref=e.merchant_invoice_ref
                WHERE a.payment_id=:id AND a.order_id=:orderId AND ${scope} ORDER BY recovery.id DESC LIMIT 50`,
                { ...params, orderId: summary.orderId })
        ]);
        const refundRows = await select(`
            SELECT ${refundFields}, ${refundBalanceFields}
            FROM ${refundFrom}
            WHERE ${refundScope}
              AND p.id=:id AND o.id=:orderId
            ORDER BY rf.id DESC LIMIT 51
        `, { ...params, orderId: summary.orderId });

        return {
            ...summary, reportingScope: environment, attempts, invoices, evidence, reviews, recoveries,
            refunds: refundRows.slice(0, 50),
            refundHistoryTruncated: refundRows.length > 50
        };
    }

    async function review(caseId, operator, body) {
        const reviewId = id(caseId);
        if (!/^[1-9][0-9]{0,19}$/.test(String(operator)) || !body ||
            Object.keys(body).length !== 2 || (!decisions.has(body.action) &&
                !['case_claimed','case_released','investigation_note'].includes(body.action))
                || !reasons.has(body.reason)) throw fault();
        return sequelize.transaction(async transaction => {
            const [affectedCase] = await select(`SELECT r.id FROM gateway_reconciliation r
                WHERE r.id=:reviewId AND r.provider='payable' AND r.environment='${environment}'
                    AND (
                        (r.evidence_kind='payment'
                            ${reasonScope}
                            AND EXISTS (
                                SELECT 1 FROM gateway_payment_evidence e
                                WHERE r.provider=e.provider
                                AND r.environment=e.environment
                                AND r.event_digest=e.event_digest
                            ))
                        OR
                        (r.evidence_kind='refund'
                            AND EXISTS (
                                SELECT 1 FROM gateway_refund_evidence re
                                WHERE r.provider=re.provider
                                AND r.environment=re.environment
                                AND r.event_digest=re.event_digest
                            ))
                    )
                FOR UPDATE`, { reviewId }, transaction);
            if (!affectedCase) throw fault('PAYMENT_UNAVAILABLE');
            if (['case_claimed','case_released','investigation_note'].includes(body.action)) {
                const [ownership] = await select(`SELECT action, CAST(user_id AS CHAR) operatorId
                    FROM audit_logs WHERE module='payment_gateway_operations'
                    AND entity_type='gateway_reconciliation' AND entity_id=:reviewId
                    AND action IN ('case_claimed','case_released')
                    ORDER BY id DESC LIMIT 1 FOR UPDATE`, { reviewId }, transaction);
                const owner = ownership?.action === 'case_claimed'
                    ? ownership.operatorId : null;
                const actor = String(operator);

                if (owner && owner !== actor) throw fault();
                if (body.action === 'case_released' && owner !== actor) throw fault();
                if (body.action === 'case_claimed' && owner === actor) {
                    return { caseId: reviewId, assignedOperatorId: actor };
                }

                const assignedOperatorId = body.action === 'case_claimed'
                    ? actor : body.action === 'case_released' ? null : owner;
                const audit = await require('./auditLogService').recordAuditLog({
                    userId: operator, action: body.action,
                    module: 'payment_gateway_operations',
                    entityType: 'gateway_reconciliation', entityId: reviewId,
                    oldValues: { assignedOperatorId: owner },
                    newValues: { assignedOperatorId, reason: body.reason },
                    transaction
                });
                return { caseId: reviewId, assignedOperatorId, auditId: String(audit.id) };
            }

            const [previous] = await select(`SELECT action FROM audit_logs WHERE module='payment_gateway_operations'
                AND entity_type='gateway_reconciliation' AND entity_id=:reviewId
                AND action IN ('acknowledged','investigating','escalated','review_complete')
                ORDER BY id DESC LIMIT 1`,
                { reviewId }, transaction);
            const audit = await require('./auditLogService').recordAuditLog({
                userId: operator, action: body.action, module: 'payment_gateway_operations',
                entityType: 'gateway_reconciliation', entityId: reviewId,
                oldValues: { reviewStatus: previous?.action ?? 'unreviewed' },
                newValues: { reviewStatus: body.action, reason: body.reason }, transaction
            });
            return { caseId: reviewId, reviewStatus: body.action, auditId: String(audit.id) };
        });
    }

    return { list, detail, review };
}

module.exports = { createGatewayOperations, parseFilters, integrationStatus };
