'use strict';

const { createHash } = require('node:crypto');
const { Op } = require('sequelize');
const { readPayableConfig } = require('../config/payableConfig');
const { createPayableService } = require('./payableService');
const { verifyRefundWebhook } = require('./payableSignatureService');
const { amountMinorUnits } = require('../utils/paymentAmount');

const scope = Object.freeze({
    provider: 'payable',
    environment: 'sandbox'
});

function reference(value, max = 150) {
    if (
        typeof value !== 'string' ||
        value.length > max ||
        !/^[A-Za-z0-9_.:-]+$/.test(value)
    ) {
        throw new Error('Invalid refund reference');
    }

    return value;
}

function money(value) {
    const minor = amountMinorUnits(value);

    if (minor <= 0n || minor > 999999999999999n) {
        throw new Error('Invalid refund amount');
    }

    return String(minor / 100n) + '.' +
        String(minor % 100n).padStart(2, '0');
}

function sameId(a, b) {
    return String(a) === String(b);
}

function createRefundReservation({ Refund, attempt, refundRef, amount, transaction }) {
    return Refund.create({ ...scope, attempt_id: attempt.id, refund_ref: refundRef, amount,
        status: 'pending' }, { transaction });
}

function createGatewayRefund({ models, env = {} }) {
    const config = readPayableConfig(env);

    if (!config.enabled || config.environment !== 'sandbox') {
        throw new Error('Sandbox refund service required');
    }

    // Even an accidental client dispatch cannot access the network.
    const client = createPayableService({
        env,
        fetchImpl: async () => {
            throw new Error('Refund network dispatch disabled');
        }
    });

    const {
        sequelize,
        Order,
        Payment,
        GatewayPaymentAttempt: Attempt,
        GatewayRefund: Refund
    } = models;

    async function reserve({ attemptId, refundRef, amount }) {
        const ref = reference(refundRef, 100);
        const requested = money(amount);

        return sequelize.transaction(async transaction => {
            const candidate = await Attempt.findOne({
                where: { id: attemptId, ...scope },
                transaction
            });

            if (!candidate) {
                throw new Error('Gateway attempt not found');
            }

            const lock = transaction.LOCK.UPDATE;

            const order = await Order.findByPk(
                candidate.order_id,
                { transaction, lock }
            );

            const payments = order
                ? await Payment.findAll({
                    where: { order_id: order.id },
                    transaction,
                    lock
                })
                : [];

            if (!order || payments.length !== 1) {
                throw new Error('Order requires reconciliation');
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
                !sameId(payment.order_id, order.id)
            ) {
                throw new Error('Refund association mismatch');
            }

            if (
                order.order_type !== 'online' ||
                payment.payment_method !== 'card' ||
                attempt.status !== 'confirmed' ||
                attempt.currency !== 'LKR'
            ) {
                throw new Error('Ineligible refund payment');
            }
            const attempts = await Attempt.findAll({
                where: { [Op.or]: [{ order_id: order.id }, { payment_id: payment.id }] },
                limit: 2, transaction, lock
            });
            if (attempts.length !== 1 || !sameId(attempts[0].id, attempt.id)) {
                throw new Error('Refund requires attempt reconciliation');
            }

            const providerOrderId =
                reference(attempt.provider_order_id);

            const providerTransactionId =
                reference(attempt.provider_transaction_id);

            if (
                payment.transaction_reference !==
                    providerTransactionId ||
                amountMinorUnits(payment.amount) !==
                    amountMinorUnits(attempt.expected_amount) ||
                amountMinorUnits(order.total_amount) !==
                    amountMinorUnits(attempt.expected_amount)
            ) {
                throw new Error('Refund financial mismatch');
            }

            const refunds = await Refund.findAll({
                where: {
                    ...scope,
                    attempt_id: attempt.id
                },
                transaction,
                lock
            });

            const existing = refunds.find(
                row => row.refund_ref === ref
            );

            if (existing) {
                if (money(existing.amount) !== requested) {
                    throw new Error('Conflicting refund reference');
                }

                return {
                    refundId: String(existing.id),
                    refundRef: ref,
                    amount: requested,
                    status: existing.status,
                    alreadyReserved: true,
                    dispatchEnabled: false
                };
            }

            const completed = refunds
                .filter(row => row.status === 'completed')
                .reduce(
                    (sum, row) =>
                        sum + amountMinorUnits(row.amount),
                    0n
                );

            const original = amountMinorUnits(
                attempt.expected_amount
            );

            const expectedStatus =
                completed === 0n
                    ? 'paid'
                    : completed < original
                        ? 'partially_refunded'
                        : 'refunded';

            if (
                payment.payment_status !== expectedStatus ||
                order.payment_status !== expectedStatus ||
                completed > original
            ) {
                throw new Error('Refund status requires reconciliation');
            }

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

            if (
                reserved + amountMinorUnits(requested) >
                original
            ) {
                throw new Error('Refund exceeds available balance');
            }

            // Validate the outbound payload before reservation.
            // No request is dispatched.
            client.prepareRefundPayload({
                orderId: providerOrderId,
                refundAmount: requested,
                originalAmount: attempt.expected_amount
            });

            const refund = await createRefundReservation({
                Refund, attempt, refundRef: ref, amount: requested, transaction
            });

            return {
                refundId: String(refund.id),
                refundRef: ref,
                amount: requested,
                status: refund.status,
                alreadyReserved: false,
                dispatchEnabled: false
            };
        });
    }

    async function ingest(data) {
        if (
            !data ||
            typeof data !== 'object' ||
            Array.isArray(data)
        ) {
            throw new Error('Invalid refund notification');
        }

        const orderId = reference(data.orderId);

        const first = data.refundTransactionId;
        const second = data.payableRefundTxId;

        if (
            first !== undefined &&
            second !== undefined &&
            first !== second
        ) {
            throw new Error('Conflicting refund identifiers');
        }

        const transactionId = reference(
            first === undefined ? second : first
        );

        const snapshot = {
            orderId,
            refundTransactionId: transactionId,
            checkValue: data.checkValue
        };

        if (!verifyRefundWebhook(
            snapshot,
            config.businessToken
        )) {
            throw new Error('Invalid refund signature');
        }

        const digest = createHash('sha256')
            .update(JSON.stringify([
                orderId,
                transactionId
            ]))
            .digest('hex');

        await sequelize.query(`
            INSERT INTO gateway_refund_evidence (
                provider,
                environment,
                event_digest,
                provider_order_id,
                provider_refund_transaction_id,
                signed_check_value
            ) VALUES (
                :provider,
                :environment,
                :digest,
                :orderId,
                :transactionId,
                :checkValue
            )
            ON DUPLICATE KEY UPDATE id = id
        `, {
            replacements: {
                ...scope,
                digest,
                orderId,
                transactionId,
                checkValue: snapshot.checkValue
            },
            logging: false
        });

        // Amount and status are not authenticated by
        // the refund signature. Never settle from them.
        return {
            accepted: true,
            digest,
            status: 'needs_reconciliation'
        };
    }

    return Object.freeze({ reserve, ingest });
}

module.exports = { createGatewayRefund, createRefundReservation };
