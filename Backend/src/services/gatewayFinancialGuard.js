'use strict';

const { amountMinorUnits } = require('../utils/paymentAmount');

const deny = reason => Object.freeze({
    allowed: false,
    reason
});

const allow = reason => Object.freeze({
    allowed: true,
    reason
});

const sameId = (a, b) =>
    a != null && b != null && String(a) === String(b);

const validReference = value =>
    typeof value === 'string' &&
    /^[A-Za-z0-9_.:-]{1,150}$/.test(value);

const verifiedStaging = Symbol('verified staging transaction');

function evaluateGatewayFinancialState({
    order,
    payments,
    attempts,
    refunds,
    operation
}, verification) {
    if (!['fulfill', 'cancel', 'delete'].includes(operation)) {
        return deny('INVALID_OPERATION');
    }

    if (!order ||
        !Array.isArray(payments) ||
        !Array.isArray(attempts) ||
        !Array.isArray(refunds)) {
        return deny('INVALID_FINANCIAL_STATE');
    }

    if (payments.some(p => !sameId(p.order_id, order.id)) ||
        attempts.some(a => !sameId(a.order_id, order.id))) {
        return deny('INVALID_FINANCIAL_ASSOCIATION');
    }

    const cards = payments.filter(
        p => p.payment_method === 'card'
    );

    if (cards.length === 0) {
        if (attempts.length || refunds.length) {
            return deny('ORPHAN_GATEWAY_RECORDS');
        }

        return allow('NON_GATEWAY_ORDER');
    }

    if (operation === 'delete') {
        return deny('GATEWAY_HISTORY_PROTECTED');
    }

    if (order.order_type !== 'online' ||
        cards.length !== 1 ||
        payments.length !== 1 ||
        attempts.length > 1) {
        return deny('INCONSISTENT_GATEWAY_RECORDS');
    }

    const payment = cards[0];

    try {
        const total = amountMinorUnits(order.total_amount);
        const paidAmount = amountMinorUnits(payment.amount);

        if (total <= 0n || total !== paidAmount) {
            return deny('PAYMENT_AMOUNT_MISMATCH');
        }

        if (attempts.length === 0) {
            if (refunds.length ||
                payment.transaction_reference ||
                order.payment_status !== 'unpaid' ||
                !['pending', 'unpaid'].includes(
                    payment.payment_status
                )) {
                return deny('MISSING_GATEWAY_ATTEMPT');
            }

            return operation === 'cancel'
                ? allow('PAYMENT_NOT_INITIATED')
                : deny('PAYMENT_NOT_VERIFIED');
        }

        const attempt = attempts[0];

        if (!sameId(attempt.payment_id, payment.id) ||
            attempt.provider !== 'payable' ||
            !['sandbox', 'live'].includes(attempt.environment) ||
            attempt.currency !== 'LKR' ||
            amountMinorUnits(attempt.expected_amount) !== total) {
            return deny('INVALID_GATEWAY_ATTEMPT');
        }

        const staging = require('../config/stagingEnvironment')
            .requiresStagingProtection(process.env);

        if (staging) {
            const sdkSettlement =
                attempt.provenance === 'payable_sdk_sandbox' &&
                require('../config/payableStagingSdkGate')
                    .payableStagingSdkEnabled(process.env) &&
                process.env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED === 'true';

            const directSettlement =
                attempt.provenance === 'payable_direct_sandbox' &&
                require('../config/payableDirectSettlementGate')
                    .payableDirectSettlementEnabled(process.env);

            const stagingSettlement =
                sdkSettlement || directSettlement;

            if (verification !== verifiedStaging || !stagingSettlement ||
                attempt.environment !== 'sandbox') {
                return deny('GATEWAY_ENVIRONMENT_MISMATCH');
            }
        } else if (
            process.env.NODE_ENV === 'production' &&
            (attempt.environment !== 'live' ||
                attempt.provenance !== 'live_provider')
        ) {
            return deny('GATEWAY_ENVIRONMENT_MISMATCH');
        }

        if (attempt.status !== 'confirmed') {
            return deny('GATEWAY_OUTCOME_REQUIRES_REVIEW');
        }

        if (!validReference(attempt.provider_order_id) ||
            !validReference(attempt.provider_transaction_id) ||
            payment.transaction_reference !==
                attempt.provider_transaction_id) {
            return deny('GATEWAY_REFERENCE_MISMATCH');
        }

        let completed = 0n;
        let reserved = 0n;
        let unresolved = false;

        const refundIds = new Set();
        const transactionIds = new Set();

        for (const refund of refunds) {
            if (!sameId(refund.attempt_id, attempt.id) ||
                refund.provider !== attempt.provider ||
                refund.environment !== attempt.environment ||
                refund.id == null ||
                refundIds.has(String(refund.id))) {
                return deny('INVALID_REFUND_ASSOCIATION');
            }

            refundIds.add(String(refund.id));

            const amount = amountMinorUnits(refund.amount);

            if (amount <= 0n || amount > total) {
                return deny('INVALID_REFUND_AMOUNT');
            }

            switch (refund.status) {
                case 'completed':
                    if (!validReference(
                        refund.provider_refund_transaction_id
                    ) || transactionIds.has(
                        refund.provider_refund_transaction_id
                    )) {
                        return deny('INVALID_REFUND_REFERENCE');
                    }

                    transactionIds.add(
                        refund.provider_refund_transaction_id
                    );

                    completed += amount;
                    reserved += amount;
                    break;

                case 'pending':
                case 'unknown':
                    unresolved = true;
                    reserved += amount;
                    break;

                case 'failed':
                case 'cancelled':
                    break;

                default:
                    return deny('INVALID_REFUND_STATUS');
            }
        }

        if (completed > total || reserved > total) {
            return deny('REFUND_AMOUNT_EXCEEDED');
        }

        const expectedStatus =
            completed === total ? 'refunded' :
            completed > 0n ? 'partially_refunded' :
            'paid';

        if (payment.payment_status !== expectedStatus ||
            order.payment_status !== expectedStatus) {
            return deny('FINANCIAL_STATUS_MISMATCH');
        }

        if (unresolved) {
            return deny('REFUND_OUTCOME_REQUIRES_REVIEW');
        }

        if (operation === 'cancel') {
            return completed === total
                ? allow('FULL_REFUND_CONFIRMED')
                : deny('REFUND_REQUIRED');
        }

        return completed === 0n
            ? allow('GATEWAY_PAYMENT_CONFIRMED')
            : deny('REFUNDED_ORDER_NOT_FULFILLABLE');

    } catch {
        return deny('INVALID_FINANCIAL_AMOUNT');
    }
}

function createGatewayFinancialGuard({ models } = {}) {
    if (!models?.Payment ||
        !models?.GatewayPaymentAttempt ||
        !models?.GatewayRefund) {
        throw new Error('FINANCIAL_GUARD_UNAVAILABLE');
    }

    async function inspect({ order, operation, transaction }) {
        if (!order?.id ||
            !transaction ||
            transaction.finished ||
            !transaction.LOCK?.UPDATE) {
            throw new Error('FINANCIAL_GUARD_TRANSACTION_REQUIRED');
        }

        // Caller must already hold the Order row lock.
        // Preserve Order -> Payment -> Attempt -> Refund lock order.

        const options = {
            transaction,
            lock: transaction.LOCK.UPDATE
        };

        const payments = await models.Payment.findAll({
            ...options,
            where: { order_id: order.id },
            order: [['id', 'ASC']]
        });

        const { Op } = require('sequelize');

        const associations = [{ order_id: order.id }];

        if (payments.length) {
            associations.push({
                payment_id: {
                    [Op.in]: payments.map(payment => payment.id)
                }
            });
        }

        const attempts = await models.GatewayPaymentAttempt.findAll({
            ...options,
            where: { [Op.or]: associations },
            order: [['id', 'ASC']]
        });

        const refunds = attempts.length
            ? await models.GatewayRefund.findAll({
                ...options,
                where: {
                    attempt_id: attempts.map(attempt => attempt.id)
                },
                order: [['id', 'ASC']]
            })
            : [];

        let verification;
        if (attempts.length && require('../config/stagingEnvironment').requiresStagingProtection()) {
            await require('../config/stagingDatabaseIdentity').verifyStagingDatabaseIdentity(models.sequelize, process.env, transaction);
            verification = verifiedStaging;
        }
        return evaluateGatewayFinancialState({
            order,
            payments,
            attempts,
            refunds,
            operation
        }, verification);
    }

    return Object.freeze({ inspect });
}

function operationForOrderStatus(status) {
    switch (status) {
        case 'confirmed':
        case 'processing':
        case 'partially_shipped':
        case 'shipped':
        case 'delivered':
            return 'fulfill';

        case 'cancelled':
        case 'returned':
            return 'cancel';

        default:
            throw new Error('UNSUPPORTED_ORDER_TRANSITION');
    }
}

module.exports = {
    operationForOrderStatus,
    evaluateGatewayFinancialState,
    createGatewayFinancialGuard
};
