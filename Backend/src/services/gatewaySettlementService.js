'use strict';

const { verifyPayableLiveDatabaseIdentity } =
    require('../config/payableLiveDatabaseIdentity');

const { payableLiveSettlementEnabled } = require('../config/payableLiveGate');


const {
    runSettlementWithConflictRecovery
} = require('./gatewaySettlementConflict');

const {
    assertDisposableDatabase,
    isolatedLiveAllowed
} = require('./gatewayDisposableDatabase');

const invoiceSettlement = require('./gatewayInvoiceSettlement');
const { Op, QueryTypes } = require('sequelize');
const {
    createGatewayReconciliation
} = require('./gatewayReconciliationService');
const { createHash } = require('node:crypto');
const { readGatewayPaymentConfig } = require('../config/payableConfig');
const { verifyPaymentWebhook } = require('./payableSignatureService');
const { amountMinorUnits } = require('../utils/paymentAmount');
const { payableSandboxSettlementEnabled } = require('../config/payableSandboxSettlementGate');
const { verifySandboxDatabaseIdentity } = require('../config/payableSandboxDatabaseIdentity');

const { classifySignedPayment } = require('./gatewayPaymentOutcome');
const {
    payableDirectSettlementEnabled,
    classifyDirectPaymentCandidate
} = require('../config/payableDirectSettlementGate');
const { isolatedReplacementEnabled, readTerminalHistory } = require('./gatewayReplacement');

const reconciliation = reason => ({
    status: 'needs_reconciliation',
    reason
});

function restoreEvidence(row) {
    return {
        merchantKey: row.signed_merchant_key,
        payableOrderId: row.provider_order_id,
        payableTransactionId: row.provider_transaction_id,
        payableAmount: row.signed_amount,
        payableCurrency: row.currency,
        invoiceNo: row.merchant_invoice_ref,
        statusCode: row.signed_status_code,
        checkValue: row.signed_check_value
    };
}

function digestEvidence(data) {
    return createHash('sha256')
        .update(JSON.stringify([
            data.merchantKey,
            data.payableOrderId,
            data.payableTransactionId,
            data.payableAmount,
            data.payableCurrency,
            data.invoiceNo,
            data.statusCode
        ]))
        .digest('hex');
}

function sameId(a, b) {
    return String(a) === String(b);
}

function matchesReference(existing, incoming) {
    return existing == null || existing === incoming;
}

function createGatewaySettlement({ models, env = {}, verifyTerminalFailure, simulateDirectApi = false, simulateLive = false }) {
    const config = readGatewayPaymentConfig(env);
    const isolatedLive = isolatedLiveAllowed(env, simulateLive);

    if (simulateLive && (!isolatedLive ||
        config.environment !== 'live' || simulateDirectApi ||
        env.PAYABLE_TEST_ACTUAL_SETTLEMENT === 'true' ||
        env.PAYABLE_TEST_DIRECT_SETTLEMENT === 'true')) {
        throw new Error('Isolated live simulation required');
    }

    if (!config.enabled || (
        config.environment !== 'sandbox' &&
        !payableLiveSettlementEnabled(env) && !isolatedLive
    )) {
        throw new Error('Sandbox settlement required');
    }

    const live = config.environment === 'live';
    const scope = Object.freeze({
        provider: 'payable',
        environment: config.environment
    });

    // The production gate is independent of the isolated live simulation.
    if (live && !isolatedLive &&
        (simulateDirectApi || !payableLiveSettlementEnabled(env))) {
        throw new Error('LIVE_SETTLEMENT_NOT_ACCEPTED');
    }
    const actualSandboxEnabled = payableSandboxSettlementEnabled(env);
    const actualDirectEnabled = payableDirectSettlementEnabled(env);

    if (actualDirectEnabled && (live || simulateDirectApi || simulateLive)) {
        throw new Error('DIRECT_SETTLEMENT_ENVIRONMENT_MISMATCH');
    }
    // Exercise the exact successful-provider settlement branch only from
    // NODE_ENV=test on the independently verified socket-only PG6 database.
    // This branch cannot satisfy the live database identity guard.
    const disposableActualSandboxTest =
        env.NODE_ENV === 'test' &&
        env.PAYABLE_TEST_ACTUAL_SETTLEMENT === 'true';
    const actualSdkSettlementMode =
        actualSandboxEnabled || disposableActualSandboxTest;
    const isolatedDirectSettlement =
        env.NODE_ENV === 'test' &&
        process.env.NODE_ENV === 'test' &&
        process.env.GATEWAY_DISPOSABLE_TEST_RUNNER === 'true' &&
        env.PAYABLE_TEST_DIRECT_SETTLEMENT === 'true' &&
        !actualSdkSettlementMode &&
        !simulateDirectApi &&
        !require('../config/stagingEnvironment')
            .requiresStagingProtection(env);

    const syntheticReplacement = simulateDirectApi && isolatedReplacementEnabled(env);
    if (simulateDirectApi && (env.NODE_ENV !== 'test' || actualSdkSettlementMode ||
        process.env.NODE_ENV !== 'test' || process.env.GATEWAY_DISPOSABLE_TEST_RUNNER !== 'true' ||
        require('../config/stagingEnvironment').requiresStagingProtection(env))) {
        throw new Error('Direct API simulation requires isolated test mode');
    }

    const {
        sequelize,
        Order,
        Payment,
        GatewayPaymentAttempt: Attempt
    } = models;

    const staging = require('../config/stagingEnvironment').requiresStagingProtection(env);
    const verifyTransaction = transaction =>
        require('../config/stagingDatabaseIdentity').verifyStagingDatabaseIdentity(sequelize, env, transaction);

    async function persistReconciliation(
        digest,
        result,
        transaction
    ) {
        if (result.status !== 'needs_reconciliation') {
            return result;
        }

        if (isolatedLive) {
                    await assertDisposableDatabase(sequelize, transaction);
                } else if (live) {
                    await verifyPayableLiveDatabaseIdentity(
                        sequelize, env, transaction
                    );
                } else if (staging) {
                    await verifyTransaction(transaction);
                }
        const rows = await sequelize.query(`
            SELECT id
            FROM gateway_payment_evidence
            WHERE provider = 'payable'
              AND environment = :environment
              AND event_digest = :digest
            LIMIT 1
            FOR UPDATE
        `, {
            replacements: { digest, environment: scope.environment },
            type: QueryTypes.SELECT,
            transaction,
            logging: false
        });

        // Missing evidence cannot have an associated
        // reconciliation journal entry.
        if (rows.length === 0) {
            return result;
        }

        const journal = createGatewayReconciliation({
            sequelize,
            enabled: true,
            environment: scope.environment,
            env,
            simulateLive: isolatedLive
        });

        return journal.record({
            kind: 'payment',
            digest,
            reason: result.reason,
            transaction
        });
    }


    async function readEvidence(digest, transaction, lock = false) {
        const rows = await sequelize.query(`
            SELECT *
            FROM gateway_payment_evidence
            WHERE provider = 'payable'
              AND environment = :environment
              AND event_digest = :digest
            ${lock ? 'FOR UPDATE' : ''}
        `, {
            replacements: { digest, environment: scope.environment },
            type: QueryTypes.SELECT,
            transaction,
            logging: false
        });

        return rows[0] || null;
    }

    async function recoverTerminalFailure(digest, adminId) {
        if (live) {
            throw new Error('TERMINAL_RECOVERY_UNAVAILABLE');
        }
        if ((!actualSdkSettlementMode && !syntheticReplacement) || typeof verifyTerminalFailure !== 'function' ||
            !/^[1-9][0-9]{0,19}$/.test(String(adminId)) ||
            typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
            throw new Error('TERMINAL_RECOVERY_UNAVAILABLE');
        }
        // This dependency must authenticate independent provider finality.
        // The HTTP caller supplies neither the outcome nor its reference.
        if (actualSandboxEnabled) await verifySandboxDatabaseIdentity(sequelize, env);
        else await assertDisposableDatabase(sequelize);
        const proof = await verifyTerminalFailure(digest);
        const expiry = syntheticReplacement && proof?.outcome === 'irreversible_expiry';
        if (proof?.digest !== digest ||
            (!expiry && !['irreversible_failure', 'irreversible_cancellation'].includes(proof.outcome)) ||
            typeof proof.reference !== 'string' ||
            !/^[A-Za-z0-9_.:-]{1,128}$/.test(proof.reference)) {
            throw new Error('TERMINAL_RECOVERY_UNAVAILABLE');
        }
        const cancelled = proof.outcome === 'irreversible_cancellation';
        return settleEvidence(digest, {
            adminId: String(adminId),
            status: expiry ? 'expired' : cancelled ? 'cancelled' : 'failed',
            paymentStatus: cancelled ? 'cancelled' : 'failed',
            errorCode: expiry ? 'VERIFIED_TERMINAL_EXPIRY' :
                cancelled ? 'VERIFIED_TERMINAL_CANCELLATION' : 'VERIFIED_TERMINAL_FAILURE',
            referenceHash: createHash('sha256').update(proof.reference).digest('hex')
        });
    }

    async function settleEvidence(digest, terminalRecovery) {
        if (
            typeof digest !== 'string' ||
            !/^[a-f0-9]{64}$/.test(digest)
        ) {
            throw new Error('Invalid evidence digest');
        }

        if (staging && !actualSandboxEnabled && !actualDirectEnabled) {
            throw new Error('STAGING_SETTLEMENT_DISABLED');
        }
        if (live && !isolatedLive) {
            await verifyPayableLiveDatabaseIdentity(sequelize, env);
        } else if (actualDirectEnabled) {
            await verifyTransaction();
        } else if (actualSandboxEnabled) {
            await verifySandboxDatabaseIdentity(sequelize, env);
        } else {
            await assertDisposableDatabase(sequelize);
        }

        return runSettlementWithConflictRecovery({
            kind: 'payment',
            digest,
            sequelize,
            persistReconciliation,
            execute: async transaction => {
                if (isolatedLive) {
                    await assertDisposableDatabase(sequelize, transaction);
                } else if (live) {
                    await verifyPayableLiveDatabaseIdentity(
                        sequelize, env, transaction
                    );
                } else if (staging) {
                    await verifyTransaction(transaction);
                }
                const result = await (async () => {
                    const initial = await readEvidence(
                        digest,
                        transaction
                    );

                    if (!initial) {
                        return reconciliation('EVIDENCE_NOT_FOUND');
                    }

                    const candidate = await Attempt.findOne({
                        where: {
                            ...scope,
                            merchant_invoice_ref:
                                initial.merchant_invoice_ref
                        },
                        transaction
                    });

                    if (!candidate) {
                        return reconciliation('UNKNOWN_INVOICE');
                    }

                    const lock = transaction.LOCK.UPDATE;

                    // Consistent lock order:
                    // Order -> Payment -> Attempt -> Evidence.

                    const order = await Order.findByPk(
                        candidate.order_id,
                        { transaction, lock }
                    );

                    if (!order) {
                        return reconciliation('ORDER_NOT_FOUND');
                    }

                    const payments = await Payment.findAll({
                        where: { order_id: order.id },
                        transaction,
                        lock
                    });

                    if (payments.length !== 1) {
                        return reconciliation('MULTIPLE_OR_MISSING_PAYMENTS');
                    }

                    const payment = payments[0];

                    const attempt = await Attempt.findOne({
                        where: {
                            id: candidate.id,
                            ...scope
                        },
                        transaction,
                        lock
                    });

                    const evidence = await readEvidence(
                        digest,
                        transaction,
                        true
                    );

                    if (!attempt || !evidence) {
                        return reconciliation('RECORD_NOT_FOUND');
                    }

                    const data = restoreEvidence(evidence);

                    if (
                        !verifyPaymentWebhook(data, config) ||
                        digestEvidence(data) !== digest
                    ) {
                        return reconciliation('INVALID_STORED_EVIDENCE');
                    }

                    const actualSdkAttempt = attempt.provenance === 'payable_sdk_sandbox';
                    const syntheticAttempt = attempt.provenance === 'synthetic_test' ||
                        (!simulateDirectApi && attempt.provenance == null);
                    const actualDirectAttempt =
                        attempt.provenance === 'payable_direct_sandbox';

                    const liveAttempt =
                        attempt.provenance === 'live_provider';

                    const liveSdkAttempt = liveAttempt && live &&
                        require('../config/payableLiveGate').payableLiveSdkConfigured(env);
                    const outcome = (actualDirectAttempt || (liveAttempt && !liveSdkAttempt))
                        ? classifyDirectPaymentCandidate(data.statusCode)
                        : classifySignedPayment(data.statusCode, {
                            sdk: actualSdkSettlementMode || simulateDirectApi || liveSdkAttempt
                        });
                    const provenanceMatches = live
                        ? liveAttempt
                        : (actualDirectEnabled || isolatedDirectSettlement)
                            ? actualDirectAttempt
                            : actualSdkSettlementMode
                                ? actualSdkAttempt
                                : syntheticAttempt;
                    if (!provenanceMatches) {
                        return reconciliation('UNMAPPED_PROVIDER_STATUS');
                    }

                    if (
                        !sameId(attempt.payment_id, payment.id) ||
                        !sameId(attempt.order_id, order.id) ||
                        !sameId(payment.order_id, order.id) ||
                        attempt.merchant_invoice_ref !== data.invoiceNo
                    ) {
                        return reconciliation('RECORD_ASSOCIATION_MISMATCH');
                    }

                    if (
                        order.order_type !== 'online' ||
                        payment.payment_method !== 'card'
                    ) {
                        return reconciliation('INELIGIBLE_PAYMENT_METHOD');
                    }

                    if (
                        data.payableCurrency !== 'LKR' ||
                        attempt.currency !== data.payableCurrency
                    ) {
                        return reconciliation('CURRENCY_MISMATCH');
                    }

                    let amount;

                    try {
                        amount = amountMinorUnits(data.payableAmount);

                        if (
                            amount <= 0n ||
                            amount !== amountMinorUnits(attempt.expected_amount) ||
                            amount !== amountMinorUnits(payment.amount) ||
                            amount !== amountMinorUnits(order.total_amount)
                        ) {
                            return reconciliation('AMOUNT_MISMATCH');
                        }
                    } catch {
                        return reconciliation('INVALID_AMOUNT');
                    }

                    if (
                        !matchesReference(
                            attempt.provider_order_id,
                            data.payableOrderId
                        ) ||
                        !matchesReference(
                            attempt.provider_transaction_id,
                            data.payableTransactionId
                        ) ||
                        !matchesReference(
                            payment.transaction_reference,
                            data.payableTransactionId
                        )
                    ) {
                        return reconciliation('REFERENCE_CONFLICT');
                    }

                    if (!terminalRecovery && outcome === 'non_success' &&
                        ['session_requested', 'awaiting_payment', 'unknown'].includes(attempt.status) &&
                        order.status === 'pending' && order.payment_status === 'unpaid' &&
                        payment.payment_status === 'pending') {
                        // Signed evidence is already durable. A card failure is
                        // an observation and does not terminate its checkout.
                        return { status: 'provider_attempt_failed' };
                    }

                    if (outcome !== (terminalRecovery ? 'non_success' : 'success_candidate')) {
                        return reconciliation('UNMAPPED_PROVIDER_STATUS');
                    }

                    if (terminalRecovery && ['failed', 'cancelled', 'expired'].includes(attempt.status)) {
                        const audit = await sequelize.query(`
                            SELECT id FROM gateway_payment_recovery_audit
                            WHERE provider = 'payable' AND environment = 'sandbox'
                              AND event_digest = :digest AND result_code = :referenceHash
                              AND status = 'settled'
                            LIMIT 1 FOR UPDATE
                        `, {
                            replacements: { digest, referenceHash: terminalRecovery.referenceHash },
                            type: QueryTypes.SELECT, transaction, logging: false
                        });
                        return audit.length && attempt.status === terminalRecovery.status &&
                            attempt.error_code === terminalRecovery.errorCode &&
                            payment.payment_status === terminalRecovery.paymentStatus
                            ? { status: 'released', alreadyReleased: true }
                            : reconciliation('TERMINAL_FAILURE_CONFLICT');
                    }

                    if (evidence.status === 'settled') {
                        if (
                            attempt.status === 'confirmed' &&
                            attempt.provider_order_id === data.payableOrderId &&
                            attempt.provider_transaction_id ===
                                data.payableTransactionId &&
                            payment.payment_status === 'paid' &&
                            payment.transaction_reference ===
                                data.payableTransactionId &&
                            order.payment_status === 'paid'
                        ) {
                            return {
                                status: 'settled',
                                alreadySettled: true
                            };
                        }

                        return reconciliation('SETTLED_STATE_CONFLICT');
                    }

                    if (
                        ['failed', 'cancelled', 'expired'].includes(
                            attempt.status
                        )
                    ) {
                        return reconciliation('LATE_PAYMENT_SUCCESS');
                    }

                    if (
                        !['session_requested', 'awaiting_payment', 'unknown']
                            .includes(attempt.status) ||
                        order.status !== 'pending' ||
                        order.payment_status !== 'unpaid' ||
                        payment.payment_status !== 'pending'
                    ) {
                        return reconciliation('INELIGIBLE_FINANCIAL_STATE');
                    }

                    const attempts = await Attempt.findAll({
                        where: (live || syntheticReplacement || actualDirectEnabled || isolatedDirectSettlement) ? {
                            [Op.or]: [{ order_id: order.id }, { payment_id: payment.id }]
                        } : { order_id: order.id },
                        transaction,
                        lock,
                        ...(syntheticReplacement ? { order: [['id', 'ASC']] } : {})
                    });

                    if (!attempts.length || !sameId(attempts.at(-1).id, attempt.id)) {
                        return reconciliation('MULTIPLE_GATEWAY_ATTEMPTS');
                    }
                    if (attempts.length > 1) {
                        const history = syntheticReplacement && await readTerminalHistory({
                            sequelize, attempts: attempts.slice(0, -1), order, payment, transaction, lock: true
                        });
                        if (!history || history.blocked) return reconciliation('MULTIPLE_GATEWAY_ATTEMPTS');
                    }

                    const now = new Date();

                    const invoice = await invoiceSettlement.lockInvoice({ models, order, payment, transaction });
                    if (!invoice) return reconciliation('INVOICE_ASSOCIATION_CONFLICT');
                    if (terminalRecovery) {
                        const successes = await sequelize.query(`
                            SELECT id FROM gateway_payment_evidence
                            WHERE provider = 'payable' AND environment = 'sandbox'
                              AND merchant_invoice_ref = :invoice AND signed_status_code IN ('1','9001')
                            LIMIT 1 FOR UPDATE
                        `, {
                            replacements: { invoice: data.invoiceNo },
                            type: QueryTypes.SELECT, transaction, logging: false
                        });
                        if (successes.length) return reconciliation('TERMINAL_FAILURE_CONFLICT');

                        const releaseError = await require('./gatewayStockReservationService').releaseReservations({
                            models, order, transaction, requireComplete: true, allowGeneralRelease: true
                        });
                        if (releaseError) return reconciliation(releaseError);
                        await attempt.update({
                            status: terminalRecovery.status,
                            error_code: terminalRecovery.errorCode,
                            ...(syntheticReplacement ? {
                                provider_order_id: data.payableOrderId,
                                provider_transaction_id: data.payableTransactionId
                            } : {}),
                            last_reconciled_at: now
                        }, { transaction });
                        await payment.update({ payment_status: terminalRecovery.paymentStatus }, { transaction });
                        await sequelize.query(`
                            INSERT INTO gateway_payment_recovery_audit
                                (provider, environment, event_digest, admin_id, status, result_code, created_at, updated_at)
                            VALUES ('payable', 'sandbox', :digest, :adminId, 'settled', :referenceHash, NOW(3), NOW(3))
                        `, {
                            replacements: { digest, ...terminalRecovery },
                            transaction, logging: false
                        });
                        return { status: 'released', alreadyReleased: false };
                    }
                    if (live || actualSdkSettlementMode ||
                        simulateDirectApi || actualDirectEnabled || isolatedDirectSettlement ||
                        await require('./comboCheckout').orderHasCombos(models, order.id, transaction)) {
                        const reservationError = await require(
                            './gatewayStockReservationService'
                        ).consumeReservations({
                            models, order, transaction
                        });

                        if (reservationError) {
                            return reconciliation(reservationError);
                        }
                    }

                    await invoiceSettlement.recordPaid({ sequelize, invoice, payment, transaction });

                    await attempt.update({
                        status: 'confirmed',
                        provider_order_id: data.payableOrderId,
                        provider_transaction_id:
                            data.payableTransactionId,
                        last_reconciled_at: now,
                        error_code: null
                    }, { transaction });

                    await payment.update({
                        payment_status: 'paid',
                        transaction_reference:
                            data.payableTransactionId,
                        payment_date: now
                    }, { transaction });

                    await order.update({
                        payment_status: 'paid'
                    }, { transaction });

                    await sequelize.query(`
                        UPDATE gateway_payment_evidence
                        SET status = 'settled'
                        WHERE provider = 'payable'
                          AND environment = :environment
                          AND event_digest = :digest
                    `, {
                        replacements: { digest, environment: scope.environment },
                        transaction,
                        logging: false
                    });

                    return {
                        status: 'settled',
                        alreadySettled: false
                    };
                })();

                return persistReconciliation(
                    digest,
                    result,
                    transaction
                );
            }
        });
    }

    return Object.freeze({
        settle: digest => settleEvidence(digest),
        recoverTerminalFailure
    });
}

module.exports = { createGatewaySettlement, assertDisposableDatabase };
