'use strict';

const {
    amountMinorUnits
} = require('../utils/paymentAmount');
const {
    createGatewaySettlement,
    assertDisposableDatabase
} = require('./gatewaySettlementService');
const { payableSandboxSettlementEnabled } = require('../config/payableSandboxSettlementGate');
const { verifySandboxDatabaseIdentity } = require('../config/payableSandboxDatabaseIdentity');

function adminError(code) {
    return Object.assign(new Error(code), { code });
}

function validId(value) {
    if (
        typeof value === 'number' &&
        !Number.isSafeInteger(value)
    ) {
        throw adminError('INVALID_IDENTIFIER');
    }

    const id = String(value ?? '');

    if (!/^[1-9][0-9]{0,19}$/.test(id)) {
        throw adminError('INVALID_IDENTIFIER');
    }

    return id;
}

function money(value) {
    if (typeof value !== 'string') {
        throw adminError('FINANCIAL_REVIEW_REQUIRED');
    }

    try {
        const amount = amountMinorUnits(value);

        if (amount <= 0n) {
            throw new Error('Invalid amount');
        }

        return amount;
    } catch {
        throw adminError('FINANCIAL_REVIEW_REQUIRED');
    }
}

function decimal(value) {
    return (
        String(value / 100n) + '.' +
        String(value % 100n).padStart(2, '0')
    );
}

function calculateRefundBalance(originalAmount, refunds) {
    const original = money(originalAmount);

    let completed = 0n;
    let reserved = 0n;

    for (const refund of refunds) {
        const amount = money(refund.amount);

        switch (refund.status) {
            case 'completed':
                completed += amount;
                break;

            case 'pending':
            case 'unknown':
                reserved += amount;
                break;

            case 'failed':
            case 'cancelled':
                break;

            default:
                throw adminError(
                    'FINANCIAL_REVIEW_REQUIRED'
                );
        }
    }

    if (completed + reserved > original) {
        throw adminError('FINANCIAL_REVIEW_REQUIRED');
    }

    return {
        originalAmount: decimal(original),
        completedAmount: decimal(completed),
        reservedAmount: decimal(reserved),
        availableAmount: decimal(
            original - completed - reserved
        ),
        expectedPaymentStatus:
            completed === 0n
                ? 'paid'
                : completed === original
                    ? 'refunded'
                    : 'partially_refunded'
    };
}

function summarizePayment({
    order,
    payment,
    attempts,
    refunds
}) {
    const base = {
        orderId: String(order.id),
        paymentId: String(payment.id),
        paymentMethod: payment.payment_method,
        paymentStatus: payment.payment_status,
        orderPaymentStatus: order.payment_status,
        currency: 'LKR',
        refundDispatchEnabled: false,
        refundReservationEnabled: false
    };

    if (
        order.order_type !== 'online' ||
        String(payment.order_id) !== String(order.id)
    ) {
        throw adminError('PAYMENT_UNAVAILABLE');
    }

    if (payment.payment_method !== 'card') {
        return {
            ...base,
            gatewayStatus: 'not_applicable',
            reconciliationRequired: attempts.length > 0,
            refundBalance: null
        };
    }

    if (attempts.length === 0) {
        return {
            ...base,
            gatewayStatus: 'not_started',
            reconciliationRequired:
                payment.payment_status !== 'pending' ||
                order.payment_status !== 'unpaid',
            refundBalance: null
        };
    }

    if (attempts.length !== 1) {
        return {
            ...base,
            gatewayStatus: 'needs_reconciliation',
            reconciliationRequired: true,
            refundBalance: null
        };
    }

    const attempt = attempts[0];

    const details = {
        attemptId: String(attempt.id),
        provider: attempt.provider,
        environment: attempt.environment,
        merchantInvoiceRef: attempt.merchant_invoice_ref,
        providerOrderId: attempt.provider_order_id,
        providerTransactionId:
            attempt.provider_transaction_id
    };

    const review = {
        ...base,
        ...details,
        gatewayStatus: 'needs_reconciliation',
        reconciliationRequired: true,
        refundBalance: null
    };

    try {
        if (
            attempt.provider !== 'payable' ||
            !['sandbox', 'live'].includes(
                attempt.environment
            ) ||
            attempt.currency !== 'LKR' ||
            String(attempt.payment_id) !==
                String(payment.id) ||
            String(attempt.order_id) !==
                String(order.id) ||
            money(attempt.expected_amount) !==
                money(payment.amount) ||
            money(payment.amount) !==
                money(order.total_amount)
        ) {
            return review;
        }

        if (attempt.status !== 'confirmed') {
            return {
                ...review,
                gatewayStatus: attempt.status
            };
        }

        if (
            !attempt.provider_order_id ||
            !attempt.provider_transaction_id ||
            payment.transaction_reference !==
                attempt.provider_transaction_id
        ) {
            return review;
        }

        for (const refund of refunds) {
            if (
                String(refund.attempt_id) !==
                    String(attempt.id) ||
                refund.provider !== attempt.provider ||
                refund.environment !== attempt.environment ||
                (
                    refund.status === 'completed' &&
                    !refund.provider_refund_transaction_id
                )
            ) {
                return review;
            }
        }

        const balance = calculateRefundBalance(
            attempt.expected_amount,
            refunds
        );

        if (
            payment.payment_status !==
                balance.expectedPaymentStatus ||
            order.payment_status !==
                balance.expectedPaymentStatus
        ) {
            return review;
        }

        return {
            ...base,
            ...details,
            gatewayStatus: 'confirmed',
            reconciliationRequired: refunds.some(
                refund => refund.status === 'unknown'
            ),
            refundBalance: balance
        };
    } catch {
        return review;
    }
}

function createGatewayAdmin({
    models,
    env = process.env,
    settlementFactory = createGatewaySettlement,
    verifyTerminalFailure,
    identityVerifier = verifySandboxDatabaseIdentity,
    disposableTestIdentityVerifier = assertDisposableDatabase
}) {
    const {
        sequelize,
        Order,
        Payment,
        GatewayPaymentAttempt: Attempt,
        GatewayRefund: Refund
    } = models;

    const live = env.NODE_ENV === 'production' &&
        !require('../config/stagingEnvironment').requiresStagingProtection(env);

    async function getPaymentOverview(paymentId) {
        const id = validId(paymentId);

        // Use a consistent MySQL snapshot across reads.
        return sequelize.transaction({
            isolationLevel: 'REPEATABLE READ'
        }, async transaction => {
            if (live) await require('../config/payableLiveDatabaseIdentity')
                .verifyPayableLiveDatabaseIdentity(sequelize, env, transaction);
            const payment = await Payment.findByPk(
                id,
                { transaction }
            );

            if (!payment) {
                throw adminError('PAYMENT_UNAVAILABLE');
            }

            const order = await Order.findByPk(
                payment.order_id,
                { transaction }
            );

            if (!order) {
                throw adminError('PAYMENT_UNAVAILABLE');
            }

            const attempts = await Attempt.findAll({
                where: { payment_id: payment.id },
                transaction,
                order: [['id', 'ASC']],
                limit: 2
            });

            if (live && attempts.some(attempt =>
                attempt.provider !== 'payable' || attempt.environment !== 'live' ||
                attempt.provenance !== 'live_provider')) {
                throw adminError('FINANCIAL_REVIEW_REQUIRED');
            }
            if (live && attempts.length === 1 && attempts[0].status === 'confirmed') {
                const attempt = attempts[0];
                const [matches] = await sequelize.query(
                    `SELECT id FROM gateway_payment_evidence
                     WHERE provider='payable' AND environment='live'
                       AND BINARY merchant_invoice_ref=BINARY :invoice
                       AND BINARY provider_order_id=BINARY :providerOrder
                       AND BINARY provider_transaction_id=BINARY :providerTransaction
                       AND status='settled' AND signed_status_code='1' AND currency='LKR'
                       AND signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
                       AND CAST(signed_amount AS DECIMAL(15,2))=:amount
                     LIMIT 1`, {
                        replacements: { invoice: attempt.merchant_invoice_ref,
                            providerOrder: attempt.provider_order_id,
                            providerTransaction: attempt.provider_transaction_id,
                            amount: attempt.expected_amount },
                        transaction, logging: false
                    }
                );
                if (!matches.length) throw adminError('FINANCIAL_REVIEW_REQUIRED');
            }
            const refunds = attempts.length === 1
                ? await Refund.findAll({
                    where: {
                        attempt_id: attempts[0].id
                    },
                    transaction
                })
                : [];

            return summarizePayment({
                order,
                payment,
                attempts,
                refunds
            });
        });
    }

    async function getReconciliationQueue({
        environment = 'sandbox',
        limit = 50
    } = {}) {
        if (
            !['sandbox', 'live'].includes(environment) ||
            (live && environment !== 'live') ||
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 100
        ) {
            throw adminError('INVALID_FILTER');
        }

        return sequelize.transaction({
            isolationLevel: 'REPEATABLE READ'
        }, async transaction => {
            if (live) await require('../config/payableLiveDatabaseIdentity')
                .verifyPayableLiveDatabaseIdentity(sequelize, env, transaction);
            // Explicit column selection prevents exposing
            // merchant keys or signed authentication values.
            const [payments] = await sequelize.query(
                `SELECT
                    CAST(id AS CHAR) AS id,
                    provider,
                    environment,
                    event_digest,
                    merchant_invoice_ref,
                    provider_order_id,
                    provider_transaction_id,
                    signed_amount,
                    currency,
                    signed_status_code,
                    status,
                    created_at
                 FROM gateway_payment_evidence
                 WHERE provider = 'payable'
                   AND environment = :environment
                   AND status = 'needs_reconciliation'
                 ORDER BY id ASC
                 LIMIT :limit`,
                {
                    replacements: { environment, limit },
                    transaction
                }
            );

            const [refunds] = await sequelize.query(
                `SELECT
                    CAST(id AS CHAR) AS id,
                    event_digest,
                    provider_order_id,
                    provider_refund_transaction_id,
                    status,
                    created_at
                 FROM gateway_refund_evidence
                 WHERE provider = 'payable'
                   AND environment = :environment
                   AND status = 'needs_reconciliation'
                 ORDER BY id ASC
                 LIMIT :limit`,
                {
                    replacements: { environment, limit },
                    transaction
                }
            );

            async function attachReasons(kind, evidence) {
                if (evidence.length === 0) {
                    return [];
                }

                const digests = evidence.map(
                    item => item.event_digest
                );

                const [rows] = await sequelize.query(
                    `SELECT DISTINCT
                        event_digest,
                        reason_code
                     FROM gateway_reconciliation
                     WHERE provider = 'payable'
                       AND environment = :environment
                       AND evidence_kind = :kind
                       AND event_digest IN (:digests)
                     ORDER BY event_digest, reason_code`,
                    {
                        replacements: {
                            environment,
                            kind,
                            digests
                        },
                        transaction,
                        logging: false
                    }
                );

                const reasons = new Map();

                for (const row of rows) {
                    if (!reasons.has(row.event_digest)) {
                        reasons.set(row.event_digest, []);
                    }

                    reasons.get(row.event_digest)
                        .push(row.reason_code);
                }

                return evidence.map(item => ({
                    ...item,
                    reconciliationReasons:
                        reasons.get(item.event_digest) || []
                }));
            }

            return {
                environment,
                payments: await attachReasons(
                    'payment',
                    payments
                ),
                refunds: await attachReasons(
                    'refund',
                    refunds
                ),
                limitPerCategory: limit,
                readOnly: true
            };
        });
    }

    async function releaseTerminalFailure({ digest, adminId }) {
        const actor = validId(adminId);
        if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
            throw adminError('INVALID_EVIDENCE');
        }
        if (typeof verifyTerminalFailure !== 'function') {
            throw adminError('RECOVERY_UNAVAILABLE');
        }
        try {
            return await settlementFactory({ models, env, verifyTerminalFailure })
                .recoverTerminalFailure(digest, actor);
        } catch {
            throw adminError('RECOVERY_UNAVAILABLE');
        }
    }

    async function recoverPaymentEvidence({ digest, adminId }) {
        if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
            throw adminError('INVALID_EVIDENCE');
        }
        const actor = validId(adminId);
        const isolatedSettlementTest = env.NODE_ENV === 'test' &&
            env.PAYABLE_TEST_ACTUAL_SETTLEMENT === 'true';
        if (!payableSandboxSettlementEnabled(env) && !isolatedSettlementTest) {
            throw adminError('RECOVERY_UNAVAILABLE');
        }

        try {
            if (isolatedSettlementTest) {
                await disposableTestIdentityVerifier(sequelize);
            } else {
                await identityVerifier(sequelize, env);
            }
            const recoveryId = await sequelize.transaction(async transaction => {
                const [evidenceRows] = await sequelize.query(`
                    SELECT id, status
                    FROM gateway_payment_evidence
                    WHERE provider = 'payable'
                      AND environment = 'sandbox'
                      AND event_digest = :digest
                    LIMIT 1
                    FOR UPDATE
                `, { replacements: { digest }, transaction, logging: false });
                const evidence = evidenceRows?.[0];
                if (!evidence || evidence.status !== 'needs_reconciliation') {
                    throw adminError('EVIDENCE_UNAVAILABLE');
                }

                const [conflictRows] = await sequelize.query(`
                    SELECT COUNT(*) AS conflict_count
                    FROM gateway_reconciliation
                    WHERE provider = 'payable'
                      AND environment = 'sandbox'
                      AND evidence_kind = 'payment'
                      AND event_digest = :digest
                `, { replacements: { digest }, transaction, logging: false });
                if (Number(conflictRows?.[0]?.conflict_count || 0) > 0) {
                    throw adminError('EVIDENCE_UNAVAILABLE');
                }

                const [limitRows] = await sequelize.query(`
                    SELECT COUNT(*) AS attempt_count
                    FROM gateway_payment_recovery_audit
                    WHERE provider = 'payable'
                      AND environment = 'sandbox'
                      AND event_digest = :digest
                      AND created_at >= DATE_SUB(NOW(3), INTERVAL 15 MINUTE)
                `, { replacements: { digest }, transaction, logging: false });
                if (Number(limitRows?.[0]?.attempt_count || 0) >= 3) {
                    throw adminError('RECOVERY_RATE_LIMITED');
                }

                await sequelize.query(`
                    INSERT INTO gateway_payment_recovery_audit
                        (provider, environment, event_digest, admin_id, status, created_at, updated_at)
                    VALUES ('payable', 'sandbox', :digest, :adminId, 'processing', NOW(3), NOW(3))
                `, { replacements: { digest, adminId: actor }, transaction, logging: false });
                const [insertedRows] = await sequelize.query(
                    'SELECT LAST_INSERT_ID() AS id',
                    { transaction, logging: false }
                );
                return insertedRows?.[0]?.id;
            });
            let outcome;
            try {
                const settlement = settlementFactory({ models, env });
                outcome = await settlement.settle(digest);
            } catch {
                outcome = { status: 'unavailable', reason: 'SETTLEMENT_UNAVAILABLE' };
            }

            const settled = ['settled', 'already_settled'].includes(outcome?.status);
            const status = settled ? 'settled' : outcome?.status === 'needs_reconciliation'
                ? 'needs_reconciliation' : 'failed';
            const allowedReason = /^[A-Z][A-Z0-9_]{0,63}$/.test(outcome?.reason || '')
                ? outcome.reason : null;
            await sequelize.query(`
                UPDATE gateway_payment_recovery_audit
                SET status = :status, result_code = :resultCode, updated_at = NOW(3)
                WHERE id = :id
            `, {
                replacements: { id: recoveryId, status, resultCode: allowedReason },
                logging: false
            });
            return { status, reason: allowedReason };
        } catch (error) {
            if (error?.code) throw error;
            throw adminError('RECOVERY_UNAVAILABLE');
        }
    }

    return Object.freeze({
        getPaymentOverview,
        getReconciliationQueue,
        recoverPaymentEvidence,
        releaseTerminalFailure,
        refundWorkflow: require('./gatewayRefundWorkflow').createGatewayRefundWorkflow({ models, env }),
        notificationRetry: require('./gatewayNotificationRetry').createGatewayNotificationRetry({ models }),
        operations: require('./gatewayOperationsService').createGatewayOperations({ models, env })
    });
}

module.exports = {
    calculateRefundBalance,
    summarizePayment,
    createGatewayAdmin
};
