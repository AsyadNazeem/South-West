'use strict';

const {
    payableLiveCheckoutEnabled,
    payableLiveSettlementEnabled
} = require('../config/payableLiveGate');


const { createHash } = require('node:crypto');
const { trace: webhookTrace } =
    require('../utils/payableWebhookDiagnostics');
const {
    createGatewayRecovery
} = require('./gatewayRecoveryService');
const { readGatewayPaymentConfig } = require('../config/payableConfig');
const { createGatewayOrchestration } = require('./gatewayOrchestrationService');
const { createGatewayPaymentEvidence } = require('./gatewayPaymentEvidenceService');
const { amountMinorUnits } = require('../utils/paymentAmount');
const { readPaymentOutcome } = require('./gatewayPaymentOutcome');
const { evaluateContinuation } = require('./gatewayContinuation');
const { readLiveResume } = require('./gatewayLiveSessionResume');
const { isolatedReplacementEnabled, readTerminalHistory, matchesSyntheticAttempt } = require('./gatewayReplacement');
const { Op } = require('sequelize');
const { payableDirectSettlementEnabled } =
    require('../config/payableDirectSettlementGate');

const { payableSandboxSettlementEnabled } = require('../config/payableSandboxSettlementGate');

function applicationError(code) {
    return Object.assign(new Error(code), { code });
}

function validId(value) {
    if (typeof value === 'number' &&
        !Number.isSafeInteger(value)) {
        return false;
    }

    if (!['string', 'number', 'bigint'].includes(typeof value)) {
        return false;
    }

    const id = String(value);

    return /^[1-9][0-9]{0,19}$/.test(id) &&
        BigInt(id) <= 18446744073709551615n;
}

function createGatewayApplication({
    models,
    env = {},
    fetchImpl,
    now = Date.now,
    verifySyntheticReplacement
}) {
    // Separate application integration gate.
    if (env.PAYABLE_APPLICATION_ENABLED !== 'true') {
        throw applicationError('GATEWAY_UNAVAILABLE');
    }

    const config = readGatewayPaymentConfig(env);

    if (!config.enabled || (
        config.environment !== 'sandbox' &&
        !payableLiveSettlementEnabled(env)
    )) {
        throw applicationError('GATEWAY_UNAVAILABLE');
    }

    const live = config.environment === 'live';
    const verifyLive = transaction => require('../config/payableLiveDatabaseIdentity')
        .verifyPayableLiveDatabaseIdentity(models.sequelize, env, transaction);

    const recovery = createGatewayRecovery({
        models,
        enabled: true,
        now,
        verifyTransaction: live ? verifyLive : undefined
    });

    const replacementEnabled = typeof verifySyntheticReplacement === 'function' && fetchImpl !== globalThis.fetch &&
        isolatedReplacementEnabled(env);
    const orchestration = !live || payableLiveCheckoutEnabled(env)
        ? createGatewayOrchestration({
            models, env, fetchImpl, allowSyntheticReplacement: replacementEnabled
        })
        : null;

    const evidence = createGatewayPaymentEvidence({
        sequelize: models.sequelize,
        env
    });

    const {
        Order,
        Payment,
        OrderAddress,
        GuestCheckoutSession,
        GuestCheckoutIdempotency,
        GatewayPaymentAttempt
    } = models;

    async function authorizeOrder(
        orderId,
        principal,
        transaction,
        allowRecovery = false,
        lock = false
    ) {
        if (!validId(orderId)) {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        const order = await Order.findByPk(orderId, {
            transaction,
            lock: lock ? transaction.LOCK.UPDATE : undefined
        });

        if (!order || order.order_type !== 'online') {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        if (principal?.type === 'recovery') {
            if (
                allowRecovery !== true ||
                !transaction ||
                order.customer_id != null
            ) {
                throw applicationError('ORDER_UNAVAILABLE');
            }

            try {
                await recovery.authorize({
                    orderId: order.id,
                    recoveryToken: principal.token,
                    transaction
                });
            } catch {
                throw applicationError('ORDER_UNAVAILABLE');
            }

            return order;
        }

        if (principal?.type === 'customer') {
            if (
                !validId(principal.customerId) ||
                order.customer_id == null ||
                String(order.customer_id) !==
                    String(principal.customerId)
            ) {
                throw applicationError('ORDER_UNAVAILABLE');
            }

            return order;
        }

        if (
            principal?.type !== 'guest' ||
            order.customer_id != null ||
            typeof principal.token !== 'string' ||
            !/^[a-f0-9]{64}$/i.test(principal.token)
        ) {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        const tokenHash = createHash('sha256')
            .update(principal.token)
            .digest('hex');

        const session = await GuestCheckoutSession.findOne({
            where: { token_hash: tokenHash },
            transaction
        });

        if (
            !session ||
            !session.consumed_at ||
            !Number.isFinite(new Date(session.expires_at).getTime()) ||
            new Date(session.expires_at).getTime() <= now()
        ) {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        const record = await GuestCheckoutIdempotency.findOne({
            where: {
                guest_checkout_session_id: session.id,
                order_id: order.id
            },
            transaction
        });

        if (!record) {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        return order;
    }

    async function getCardPayment(order, transaction, lock = false) {
        const payments = await Payment.findAll({
            where: { order_id: order.id },
            transaction,
            lock: lock ? transaction.LOCK.UPDATE : undefined
        });

        if (
            payments.length !== 1 ||
            payments[0].payment_method !== 'card'
        ) {
            throw applicationError('PAYMENT_UNAVAILABLE');
        }

        return payments[0];
    }

    async function trustedDetails(order) {
        const addresses = await OrderAddress.findAll({
            where: { order_id: order.id }
        });

        const billing = addresses.filter(
            row => row.address_type === 'billing'
        );

        const shipping = addresses.filter(
            row => row.address_type === 'shipping'
        );

        if (
            billing.length > 1 ||
            shipping.length !== 1
        ) {
            throw applicationError('ADDRESS_UNAVAILABLE');
        }

        const address = billing[0] || shipping[0];

        const name = String(address.recipient_name || '')
            .trim()
            .split(/\s+/);

        let customerEmail = order.customer_email;

        // The hosted checkout uses the current account. The historical order
        // snapshot is used independently to authorize paid invoice delivery.
        if (order.customer_id != null) {
            const customer = await models.Customer?.findByPk(
                order.customer_id
            );
            customerEmail = customer?.email;
        }

        // Do not invent missing provider-required details.
        if (name.length < 2) {
            throw applicationError('CUSTOMER_DETAILS_REQUIRED');
        }

        const details = {
            logoUrl: env.PAYABLE_LOGO_URL,
            orderDescription: `South West order ${order.order_number}`,
            customerFirstName: name.shift(),
            customerLastName: name.join(' '),
            customerMobilePhone: address.phone,
            customerEmail,
            billingAddressStreet: address.address_line_1,
            billingAddressCity: address.city,
            billingAddressCountry: address.country,
            billingAddressPostcodeZip: address.postal_code
        };

        for (const value of Object.values(details)) {
            if (typeof value !== 'string' || !value.trim()) {
                throw applicationError('CUSTOMER_DETAILS_REQUIRED');
            }
        }

        return details;
    }

    async function createSession({ orderId, principal, replacementAttemptId }) {
        if (!orchestration || (live && !payableLiveCheckoutEnabled(env))) {
            throw applicationError('GATEWAY_UNAVAILABLE');
        }
        if (live) await verifyLive();
        const order = await authorizeOrder(orderId, principal);
        const payment = await getCardPayment(order);
        if (replacementAttemptId !== undefined &&
            (!replacementEnabled || typeof replacementAttemptId !== 'string' || !validId(replacementAttemptId))) {
            throw applicationError('TERMINAL_RETRY_UNAVAILABLE');
        }

        if (
            order.status !== 'pending' ||
            order.payment_status !== 'unpaid' ||
            !(payment.payment_status === 'pending' ||
                (replacementEnabled && ['failed', 'cancelled'].includes(payment.payment_status))) ||
            amountMinorUnits(payment.amount) !==
                amountMinorUnits(order.total_amount)
        ) {
            throw applicationError('PAYMENT_UNAVAILABLE');
        }

        const customerDetails = await trustedDetails(order);

        // Orchestration repeats financial eligibility checks
        // under database locks before dispatch.
        try {
            const session = await orchestration.createSession({
                paymentId: payment.id,
                customerDetails,
                validateDispatch: async ({ order: lockedOrder, payment: lockedPayment, transaction }) => {
                    await authorizeOrder(lockedOrder.id, principal, transaction);
                    const attempts = await GatewayPaymentAttempt.findAll({
                        where: replacementEnabled ? {
                            [Op.or]: [{ payment_id: lockedPayment.id }, { order_id: lockedOrder.id }]
                        } : { payment_id: lockedPayment.id },
                        ...(replacementEnabled ? { order: [['id', 'ASC']] } : { limit: 1 }), transaction,
                        lock: transaction.LOCK.UPDATE
                    });
                    const eligibility = await evaluateContinuation({
                        models, order: lockedOrder, payment: lockedPayment, attempts, transaction, lock: true,
                        verifyReplacement: replacementEnabled ? verifySyntheticReplacement : undefined,
                        acquire: replacementEnabled, replacementAttemptId
                    });
                    if (eligibility.action === 'none') throw applicationError(eligibility.reason);
                    if (replacementAttemptId !== undefined && eligibility.action !== 'dispatch_replacement') {
                        throw applicationError('TERMINAL_RETRY_UNAVAILABLE');
                    }
                    return eligibility.action;
                }
            });
            return replacementEnabled && principal.type === 'guest'
                ? { ...session, retainGuestCheckoutContext: true } : session;
        } catch (error) {
            if (['ORDER_UNAVAILABLE', 'ORDER_TERMS_REVIEW_REQUIRED', 'RESERVED_STOCK_UNAVAILABLE',
                'PAYMENT_UNAVAILABLE', 'REQUOTE_REQUIRED', 'TERMINAL_RETRY_UNAVAILABLE'].includes(error.code)) throw error;
            throw applicationError('PAYMENT_REVIEW_REQUIRED');
        }
    }

    async function getStatus({ orderId, principal }) {
        if (replacementEnabled) {
            await require('./gatewaySettlementService').assertDisposableDatabase(models.sequelize);
        }
        return models.sequelize.transaction({
            isolationLevel: 'REPEATABLE READ'
        }, async transaction => {
            if (live) await verifyLive(transaction);
            const order = await authorizeOrder(
                orderId, principal, transaction, true
            );

            const payment = await getCardPayment(
                order, transaction
            );

            // Include every attempt for the payment.
            // A different provider, environment or order
            // association must not be hidden from recovery.
            const attempts = await GatewayPaymentAttempt.findAll({
                where: {
                    [Op.or]: [{ payment_id: payment.id }, { order_id: order.id }]
                },
                attributes: [
                    'id',
                    'order_id',
                    'payment_id',
                    'provider',
                    'environment',
                    'status',
                    'created_at',
                    'provenance',
                    'error_code',
                    'merchant_invoice_ref',
                    'expected_amount',
                    'currency',
                    'provider_order_id',
                    'provider_transaction_id'
                ],
                ...(replacementEnabled ? { order: [['id', 'ASC']] } : { limit: 2 }),
                transaction
            });

            let outcome;
            try {
                let visibleAttempts = attempts;
                let historicalConflict = false;
                if (replacementEnabled && attempts.length > 1 &&
                    matchesSyntheticAttempt(attempts.at(-1), order, payment)) {
                    const history = await readTerminalHistory({ sequelize: models.sequelize,
                        attempts: attempts.slice(0, -1), order, payment, transaction });
                    if (history && (!history.blocked || (order.payment_status === 'paid' && payment.payment_status === 'paid'))) {
                        visibleAttempts = attempts.slice(-1);
                        historicalConflict = history.blocked;
                    }
                }
                outcome = await readPaymentOutcome({
                    sequelize: models.sequelize, order, payment, attempts: visibleAttempts, transaction, now, env,
                    syntheticTerminalExpiry: replacementEnabled,
                    environment: config.environment,
                    staging: require('../config/stagingEnvironment').requiresStagingProtection(env)
                });
                if (historicalConflict) outcome.reconciliationRequired = true;
            } catch {
                outcome = { gatewayStatus: 'needs_reconciliation', reconciliationRequired: true };
            }

            const status = {
                orderId: String(order.id),
                orderStatus: order.status,
                paymentStatus: payment.payment_status,
                orderPaymentStatus: order.payment_status,
                gatewayStatus: outcome.gatewayStatus
            };
            if (outcome.checkoutActivity) status.checkoutActivity = outcome.checkoutActivity;
            if ((replacementEnabled || live) && outcome.reconciliationRequired) status.reconciliationRequired = true;
            try {
                status.continuation = live && !payableLiveCheckoutEnabled(env)
                    ? { action: 'none', reason: 'PAYMENT_UNAVAILABLE' }
                    : principal.type === 'recovery'
                    ? { action: 'none', reason: 'RECOVERY_READ_ONLY' }
                    : await evaluateContinuation({
                        models, order, payment, attempts, transaction, outcome: outcome.gatewayStatus,
                        verifyReplacement: replacementEnabled ? verifySyntheticReplacement : undefined
                    });
            } catch {
                status.continuation = { action: 'none', reason: 'PAYMENT_REVIEW_REQUIRED' };
            }
            if (live && principal.type === 'customer' && status.continuation.action === 'none') {
                try {
                    const resume = await readLiveResume({
                        models, env, order, payment, attempts, outcome, transaction, now
                    });
                    if (resume) status.continuation = resume.continuation;
                } catch {
                    status.continuation = { action: 'none', reason: 'PAYMENT_REVIEW_REQUIRED' };
                }
            }
            if (status.gatewayStatus === 'confirmed' && status.paymentStatus === 'paid') {
                status.receipt = {
                    orderReference: order.order_number,
                    amount: String(payment.amount),
                    currency: 'LKR',
                    canViewOrder: principal.type === 'customer'
                };
            }
            return status;
        });
    }

    async function verifyPayment({ orderId, principal }) {
        if (
            !live ||
            !payableLiveSettlementEnabled(env) ||
            env.PAYABLE_RETURN_VERIFICATION_ENABLED !== 'true'
        ) {
            throw applicationError('GATEWAY_UNAVAILABLE');
        }

        const {
            selectEligibleAttempt,
            verifyReturnAttempt
        } = require('./gatewayReturnVerification');

        const attempt = await models.sequelize.transaction({
            isolationLevel: 'REPEATABLE READ'
        }, async transaction => {
            await verifyLive(transaction);

            const order = await authorizeOrder(
                orderId, principal, transaction, false
            );

            const payment = await getCardPayment(
                order, transaction
            );

            const attempts = await GatewayPaymentAttempt.findAll({
                where: {
                    [Op.or]: [
                        { payment_id: payment.id },
                        { order_id: order.id }
                    ]
                },
                attributes: [
                    'id',
                    'order_id',
                    'payment_id',
                    'provider',
                    'environment',
                    'provenance',
                    'status',
                    'currency',
                    'expected_amount',
                    'merchant_invoice_ref',
                    'provider_session_uid',
                    'provider_status_indicator',
                    'provider_order_id',
                    'provider_transaction_id'
                ],
                limit: 2,
                transaction,
                logging: false
            });

            return selectEligibleAttempt(
                order, payment, attempts
            );
        });

        // Provider network calls run outside the database
        // transaction. Settlement performs its own checks.
        if (!attempt) {
            return { checked: false, settled: false };
        }

        try {
            const {
                createPayableStatusService
            } = require('./payableStatusService');

            const service = createPayableStatusService({
                env,
                fetchImpl: fetchImpl || globalThis.fetch
            });

            const outcome = await verifyReturnAttempt({
                attempt,
                check: value => service.check(value),
                settle: evidence => ingestWebhook(evidence)
            });

            try {
                console.warn('[PAYABLE_RETURN]', JSON.stringify({
                    event: 'RETURN_VERIFICATION_RESULT',
                    orderId: String(attempt.order_id),
                    attemptId: String(attempt.id),
                    checked: outcome.checked,
                    settled: outcome.settled
                }));
            } catch {
                // Logging must not affect payment processing.
            }

            return outcome;
        } catch {
            console.warn(
                '[PAYABLE_RETURN] VERIFICATION_UNAVAILABLE'
            );

            return { checked: false, settled: false };
        }
    }

    async function resumeSession({ orderId, principal }) {
        if (!live || !payableLiveCheckoutEnabled(env) ||
            env.PAYABLE_LIVE_SESSION_RESUME_ENABLED !== 'true') {
            throw applicationError('GATEWAY_UNAVAILABLE');
        }
        if (principal?.type !== 'customer') throw applicationError('ORDER_UNAVAILABLE');
        return models.sequelize.transaction({ isolationLevel: 'READ COMMITTED' }, async transaction => {
            await verifyLive(transaction);
            // Same lock order as settlement. No new provider request or database writes.
            const order = await authorizeOrder(orderId, principal, transaction, false, true);
            const payment = await getCardPayment(order, transaction, true);
            const attempts = await GatewayPaymentAttempt.findAll({
                where: { [Op.or]: [{ payment_id: payment.id }, { order_id: order.id }] },
                limit: 2, transaction, lock: transaction.LOCK.UPDATE
            });
            const outcome = await readPaymentOutcome({
                sequelize: models.sequelize, order, payment, attempts, transaction, env, now,
                environment: 'live'
            });
            const resume = await readLiveResume({
                models, env, order, payment, attempts, outcome, transaction, lock: true, now
            });
            if (!resume) throw applicationError('PAYMENT_REVIEW_REQUIRED');
            return { status: 'awaiting_payment', paymentPage: resume.paymentPage };
        });
    }

    async function issueRecovery({ orderId, principal }) {
        if (principal?.type !== 'guest') {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        try {
            return await recovery.issue({
                orderId,
                checkoutToken: principal.token
            });
        } catch {
            throw applicationError('ORDER_UNAVAILABLE');
        }
    }

    async function ingestWebhook(data) {
        // Never settle from a browser redirect or unsigned data.
        // Numeric field coercion is deliberately unsupported.
        try {
            const stored = await evidence.ingest(data);
            if (
                (config.environment === 'sandbox' &&
                    (payableSandboxSettlementEnabled(env) ||
                        payableDirectSettlementEnabled(env))) ||
                (config.environment === 'live' &&
                    payableLiveSettlementEnabled(env))
            ) {
                webhookTrace('SETTLEMENT_STARTED', env);
                const settlement = require('./gatewaySettlementService').createGatewaySettlement({ models, env });
                const result = await settlement.settle(stored.digest);
                webhookTrace('SETTLEMENT_COMPLETED', env);
                return { accepted: true, settled: result.status === 'settled', settlementStatus: result.status };
            }
            webhookTrace('SETTLEMENT_DISABLED', env);
            return { accepted: true, settled: false, settlementStatus: 'disabled' };
        } catch {
            webhookTrace('APPLICATION_REJECTED', env);
            throw applicationError('WEBHOOK_NOT_ACCEPTED');
        }
    }

    return Object.freeze({
        createSession,
        resumeSession,
        getStatus,
        verifyPayment,
        issueRecovery,
        ingestWebhook
    });
}

module.exports = { createGatewayApplication };
