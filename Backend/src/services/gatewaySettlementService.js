'use strict';

const {
    runSettlementWithConflictRecovery
} = require('./gatewaySettlementConflict');

const invoiceSettlement = require('./gatewayInvoiceSettlement');
const { QueryTypes } = require('sequelize');
const {
    createGatewayReconciliation
} = require('./gatewayReconciliationService');
const { createHash } = require('node:crypto');
const { readPayableConfig } = require('../config/payableConfig');
const { verifyPaymentWebhook } = require('./payableSignatureService');
const { amountMinorUnits } = require('../utils/paymentAmount');
const { payableSandboxSettlementEnabled } = require('../config/payableSandboxSettlementGate');
const { verifySandboxDatabaseIdentity } = require('../config/payableSandboxDatabaseIdentity');

const scope = Object.freeze({
    provider: 'payable',
    environment: 'sandbox'
});

const reconciliation = reason => ({
    status: 'needs_reconciliation',
    reason
});

async function assertDisposableDatabase(sequelize) {
    const socket = sequelize.options?.dialectOptions?.socketPath;

    if (!/^\/tmp\/sw-pg6-db\.[A-Za-z0-9]+\/mysql\.sock$/.test(
        socket || ''
    )) {
        throw new Error('Disposable database required');
    }

    const [server] = await sequelize.query(`
        SELECT
            @@datadir AS dir,
            @@skip_networking AS isolated,
            DATABASE() AS database_name
    `, {
        type: QueryTypes.SELECT,
        logging: false
    });

    const directory = String(server.dir)
        .replace(/^\/private/, '')
        .replace(/\/$/, '');

    if (
        Number(server.isolated) !== 1 ||
        directory !== socket.replace(/mysql\.sock$/, 'data') ||
        !/^pg6_test_[a-f0-9]+$/.test(server.database_name)
    ) {
        throw new Error('Disposable database required');
    }
}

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

function createGatewaySettlement({ models, env = {} }) {
    const config = readPayableConfig(env);

    if (!config.enabled || config.environment !== 'sandbox') {
        throw new Error('Sandbox settlement required');
    }

    // No real provider status mapping is enabled.
    // This service is currently restricted to disposable databases.
    const actualSandboxEnabled = payableSandboxSettlementEnabled(env);
    // Exercise the exact successful-provider settlement branch only from
    // NODE_ENV=test on the independently verified socket-only PG6 database.
    // This branch cannot satisfy the live database identity guard.
    const disposableActualSandboxTest =
        env.NODE_ENV === 'test' &&
        env.PAYABLE_TEST_ACTUAL_SETTLEMENT === 'true';
    const actualSdkSettlementMode =
        actualSandboxEnabled || disposableActualSandboxTest;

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

        if (staging) await verifyTransaction(transaction);
        const rows = await sequelize.query(`
            SELECT id
            FROM gateway_payment_evidence
            WHERE provider = 'payable'
              AND environment = 'sandbox'
              AND event_digest = :digest
            LIMIT 1
            FOR UPDATE
        `, {
            replacements: { digest },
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
            enabled: true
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
              AND environment = 'sandbox'
              AND event_digest = :digest
            ${lock ? 'FOR UPDATE' : ''}
        `, {
            replacements: { digest },
            type: QueryTypes.SELECT,
            transaction,
            logging: false
        });

        return rows[0] || null;
    }

    async function settle(digest) {
        if (
            typeof digest !== 'string' ||
            !/^[a-f0-9]{64}$/.test(digest)
        ) {
            throw new Error('Invalid evidence digest');
        }

        if (staging && !actualSandboxEnabled) throw new Error('STAGING_SETTLEMENT_DISABLED');
        if (actualSandboxEnabled) await verifySandboxDatabaseIdentity(sequelize, env);
        else await assertDisposableDatabase(sequelize);

        return runSettlementWithConflictRecovery({
            kind: 'payment',
            digest,
            sequelize,
            persistReconciliation,
            execute: async transaction => {
                if (staging) await verifyTransaction(transaction);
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
                    const syntheticAttempt = attempt.provenance === 'synthetic_test' || attempt.provenance == null;
                    if ((actualSdkSettlementMode && (!actualSdkAttempt || data.statusCode !== '1')) ||
                        (!actualSdkSettlementMode && (actualSdkAttempt || (!syntheticAttempt || data.statusCode !== '9001'))) ||
                        (!actualSdkAttempt && !syntheticAttempt)) {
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
                        where: { order_id: order.id },
                        transaction,
                        lock
                    });

                    if (
                        attempts.length !== 1 ||
                        !sameId(attempts[0].id, attempt.id)
                    ) {
                        return reconciliation('MULTIPLE_GATEWAY_ATTEMPTS');
                    }

                    const now = new Date();

                    const invoice = await invoiceSettlement.lockInvoice({ models, order, payment, transaction });
                    if (!invoice) return reconciliation('INVOICE_ASSOCIATION_CONFLICT');
                    if (actualSandboxEnabled) {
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
                          AND environment = 'sandbox'
                          AND event_digest = :digest
                    `, {
                        replacements: { digest },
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

    return Object.freeze({ settle });
}

module.exports = { createGatewaySettlement, assertDisposableDatabase };
