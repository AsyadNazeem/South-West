'use strict';

const {
    runSettlementWithConflictRecovery
} = require('./gatewaySettlementConflict');

const invoiceSettlement = require('./gatewayInvoiceSettlement');
const { Op, QueryTypes } = require('sequelize');
const {
    createGatewayReconciliation
} = require('./gatewayReconciliationService');
const { createHash } = require('node:crypto');
const { readPayableConfig } = require('../config/payableConfig');
const { verifyRefundWebhook } = require('./payableSignatureService');
const { amountMinorUnits } = require('../utils/paymentAmount');

const scope = Object.freeze({
    provider: 'payable',
    environment: 'sandbox'
});

function sameId(a, b) {
    return String(a) === String(b);
}

function reconciliation(reason) {
    return {
        status: 'needs_reconciliation',
        reason
    };
}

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

function createGatewayRefundSettlement({
    models,
    env = {},
    verifySyntheticOutcome
}) {
    const config = readPayableConfig(env);

    if (
        !config.enabled ||
        config.environment !== 'sandbox'
    ) {
        throw new Error('Sandbox refund settlement required');
    }

    if (typeof verifySyntheticOutcome !== 'function') {
        throw new Error('Independent synthetic verifier required');
    }

    const {
        sequelize,
        Order,
        Payment,
        GatewayPaymentAttempt: Attempt,
        GatewayRefund: Refund
    } = models;

    async function persistReconciliation(
        digest,
        result,
        transaction
    ) {
        if (result.status !== 'needs_reconciliation') {
            return result;
        }

        const rows = await sequelize.query(`
            SELECT id
            FROM gateway_refund_evidence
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
            kind: 'refund',
            digest,
            reason: result.reason,
            transaction
        });
    }


    async function settle({ attemptId, refundRef, digest }) {
        if (
            typeof digest !== 'string' ||
            !/^[a-f0-9]{64}$/.test(digest) ||
            typeof refundRef !== 'string' ||
            !/^[A-Za-z0-9_.:-]{1,100}$/.test(refundRef)
        ) {
            throw new Error('Invalid settlement reference');
        }

        await assertDisposableDatabase(sequelize);

        // This verifier is synthetic and is never a
        // production provider verification mechanism.
        const outcome = await verifySyntheticOutcome({
            attemptId,
            refundRef,
            digest
        });

        if (
            !outcome ||
            outcome.source !== 'synthetic_test' ||
            !['completed', 'failed', 'cancelled'].includes(outcome.status) ||
            outcome.currency !== 'LKR'
        ) {
            return sequelize.transaction(transaction =>
                persistReconciliation(
                    digest,
                    reconciliation('UNVERIFIED_REFUND_OUTCOME'),
                    transaction
                )
            );
        }

        let verifiedAmount;

        try {
            verifiedAmount = amountMinorUnits(outcome.amount);
        } catch {
            return sequelize.transaction(transaction =>
                persistReconciliation(
                    digest,
                    reconciliation('INVALID_REFUND_AMOUNT'),
                    transaction
                )
            );
        }

        if (verifiedAmount <= 0n) {
            return sequelize.transaction(transaction =>
                persistReconciliation(
                    digest,
                    reconciliation('INVALID_REFUND_AMOUNT'),
                    transaction
                )
            );
        }

        return runSettlementWithConflictRecovery({
            kind: 'refund',
            digest,
            sequelize,
            persistReconciliation,
            execute: async transaction => {
                const result = await (async () => {
                    const candidate = await Attempt.findOne({
                        where: { id: attemptId, ...scope },
                        transaction
                    });

                    if (!candidate) {
                        return reconciliation('UNKNOWN_ATTEMPT');
                    }

                    const lock = transaction.LOCK.UPDATE;

                    const order = await Order.findByPk(
                        candidate.order_id,
                        { transaction, lock }
                    );

                    if (!order) {
                        return reconciliation('UNKNOWN_ORDER');
                    }

                    const payments = await Payment.findAll({
                        where: { order_id: order.id },
                        transaction,
                        lock
                    });

                    if (payments.length !== 1) {
                        return reconciliation('PAYMENT_ASSOCIATION_CONFLICT');
                    }

                    const payment = payments[0];

                    const attempt = await Attempt.findOne({
                        where: { id: attemptId, ...scope },
                        transaction,
                        lock
                    });

                    if (
                        !attempt ||
                        !sameId(attempt.order_id, order.id) ||
                        !sameId(attempt.payment_id, payment.id) ||
                        !sameId(payment.order_id, order.id) ||
                        order.order_type !== 'online' ||
                        payment.payment_method !== 'card' ||
                        attempt.provenance !== 'synthetic_test' ||
                        attempt.status !== 'confirmed' ||
                        attempt.currency !== 'LKR' ||
                        !attempt.provider_order_id ||
                        !attempt.provider_transaction_id ||
                        payment.transaction_reference !==
                            attempt.provider_transaction_id
                    ) {
                        return reconciliation('INELIGIBLE_REFUND_PAYMENT');
                    }
                    const attempts = await Attempt.findAll({
                        where: { [Op.or]: [{ order_id: order.id }, { payment_id: payment.id }] },
                        limit: 2, transaction, lock
                    });
                    if (attempts.length !== 1 || !sameId(attempts[0].id, attempt.id)) {
                        return reconciliation('MULTIPLE_GATEWAY_ATTEMPTS');
                    }

                    const refunds = await Refund.findAll({
                        where: {
                            ...scope,
                            attempt_id: attempt.id
                        },
                        transaction,
                        lock
                    });

                    const refund = refunds.find(
                        row => row.refund_ref === refundRef
                    );

                    if (!refund) {
                        return reconciliation('UNKNOWN_REFUND');
                    }
                    const [workflow] = await sequelize.query(
                        'SELECT state FROM gateway_refund_requests WHERE refund_id=? FOR UPDATE', {
                            replacements: [refund.id], transaction, type: QueryTypes.SELECT, logging: false
                        });
                    if (workflow && workflow.state !== 'submitted') return reconciliation('REFUND_EXECUTION_NOT_SUBMITTED');

                    const [evidence] = await sequelize.query(`
                        SELECT *
                        FROM gateway_refund_evidence
                        WHERE provider = 'payable'
                          AND environment = 'sandbox'
                          AND event_digest = :digest
                        FOR UPDATE
                    `, {
                        replacements: { digest },
                        type: QueryTypes.SELECT,
                        transaction,
                        logging: false
                    });

                    if (!evidence) {
                        return reconciliation('MISSING_REFUND_EVIDENCE');
                    }

                    const signed = {
                        orderId: evidence.provider_order_id,
                        refundTransactionId:
                            evidence.provider_refund_transaction_id,
                        checkValue: evidence.signed_check_value
                    };

                    const expectedDigest = createHash('sha256')
                        .update(JSON.stringify([
                            signed.orderId,
                            signed.refundTransactionId
                        ]))
                        .digest('hex');

                    if (
                        expectedDigest !== digest ||
                        !verifyRefundWebhook(
                            signed,
                            config.businessToken
                        )
                    ) {
                        return reconciliation('INVALID_REFUND_EVIDENCE');
                    }

                    if (
                        signed.orderId !== attempt.provider_order_id ||
                        outcome.orderId !== signed.orderId ||
                        outcome.refundTransactionId !==
                            signed.refundTransactionId ||
                        outcome.refundRef !== refundRef ||
                        verifiedAmount !== amountMinorUnits(refund.amount)
                    ) {
                        return reconciliation('REFUND_OUTCOME_MISMATCH');
                    }

                    const original = amountMinorUnits(
                        attempt.expected_amount
                    );

                    if (
                        original !== amountMinorUnits(payment.amount) ||
                        original !== amountMinorUnits(order.total_amount)
                    ) {
                        return reconciliation('ORIGINAL_AMOUNT_MISMATCH');
                    }

                    const completed = refunds
                        .filter(row => row.status === 'completed')
                        .reduce(
                            (sum, row) =>
                                sum + amountMinorUnits(row.amount),
                            0n
                        );

                    const reserved = refunds
                        .filter(row =>
                            ['pending', 'unknown', 'completed']
                                .includes(row.status)
                        )
                        .reduce(
                            (sum, row) =>
                                sum + amountMinorUnits(row.amount),
                            0n
                        );

                    const statusFor = total =>
                        total === 0n
                            ? 'paid'
                            : total === original
                                ? 'refunded'
                                : 'partially_refunded';

                    if (
                        completed > original ||
                        reserved > original ||
                        payment.payment_status !== statusFor(completed) ||
                        order.payment_status !== statusFor(completed)
                    ) {
                        return reconciliation('REFUND_BALANCE_CONFLICT');
                    }

                    if (outcome.status !== 'completed') {
                        if (refund.status === outcome.status &&
                            refund.provider_refund_transaction_id === signed.refundTransactionId &&
                            evidence.status === 'reviewed') {
                            return { status: outcome.status, alreadySettled: true };
                        }
                        if (!['pending','unknown'].includes(refund.status) || evidence.status !== 'needs_reconciliation' ||
                            (refund.provider_refund_transaction_id != null &&
                                refund.provider_refund_transaction_id !== signed.refundTransactionId)) {
                            return reconciliation('REFUND_OUTCOME_CONFLICT');
                        }
                        const invoice = await invoiceSettlement.lockInvoice({ models, order, payment, transaction, refunded: true });
                        if (!invoice || !await invoiceSettlement.matchesRefundAdjustments({
                            sequelize, invoice, refunds, transaction
                        })) return reconciliation('INVOICE_REFUND_HISTORY_CONFLICT');
                        await refund.update({ status: outcome.status, provider_refund_transaction_id: signed.refundTransactionId }, { transaction });
                        if (workflow) await sequelize.query('UPDATE gateway_refund_requests SET failure_category=NULL WHERE refund_id=?', {
                            replacements: [refund.id], transaction, logging: false
                        });
                        await sequelize.query(`UPDATE gateway_refund_evidence SET status='reviewed'
                            WHERE provider='payable' AND environment='sandbox' AND event_digest=?`, {
                            replacements: [digest], transaction, logging: false
                        });
                        return { status: outcome.status, alreadySettled: false };
                    }

                    if (refund.status === 'completed') {
                        if (
                            refund.provider_refund_transaction_id ===
                                signed.refundTransactionId &&
                            evidence.status === 'reviewed'
                        ) {
                            return {
                                status: 'completed',
                                alreadySettled: true
                            };
                        }

                        return reconciliation('COMPLETED_REFUND_CONFLICT');
                    }

                    if (!['pending', 'unknown'].includes(refund.status)) {
                        return reconciliation('LATE_REFUND_SUCCESS');
                    }

                    if (
                        evidence.status !== 'needs_reconciliation' ||
                        (
                            refund.provider_refund_transaction_id != null &&
                            refund.provider_refund_transaction_id !==
                                signed.refundTransactionId
                        )
                    ) {
                        return reconciliation('REFUND_REFERENCE_CONFLICT');
                    }

                    const nextTotal = completed + verifiedAmount;

                    if (nextTotal > original) {
                        return reconciliation('REFUND_EXCEEDS_ORIGINAL');
                    }

                    const invoice = await invoiceSettlement.lockInvoice({ models, order, payment, transaction, refunded: true });
                    if (!invoice) return reconciliation('INVOICE_ASSOCIATION_CONFLICT');
                    const recorded = await invoiceSettlement.recordRefund({
                        sequelize, invoice, refund, refunds, full: nextTotal === original, transaction
                    });
                    if (!recorded) return reconciliation('INVOICE_REFUND_HISTORY_CONFLICT');

                    await refund.update({
                        status: 'completed',
                        provider_refund_transaction_id:
                            signed.refundTransactionId
                    }, { transaction });
                    if (workflow) await sequelize.query('UPDATE gateway_refund_requests SET failure_category=NULL WHERE refund_id=?', {
                        replacements: [refund.id], transaction, logging: false
                    });

                    const nextStatus = statusFor(nextTotal);

                    await payment.update({
                        payment_status: nextStatus
                    }, { transaction });

                    await order.update({
                        payment_status: nextStatus
                    }, { transaction });

                    await sequelize.query(`
                        UPDATE gateway_refund_evidence
                        SET status = 'reviewed'
                        WHERE provider = 'payable'
                          AND environment = 'sandbox'
                          AND event_digest = :digest
                    `, {
                        replacements: { digest },
                        transaction,
                        logging: false
                    });

                    return {
                        status: 'completed',
                        paymentStatus: nextStatus,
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

module.exports = { createGatewayRefundSettlement };
