'use strict';

const { createHash } = require('node:crypto');
const {
    createGatewayRecovery
} = require('./gatewayRecoveryService');
const { readPayableConfig } = require('../config/payableConfig');
const { createGatewayOrchestration } = require('./gatewayOrchestrationService');
const { createGatewayPaymentEvidence } = require('./gatewayPaymentEvidenceService');
const { amountMinorUnits } = require('../utils/paymentAmount');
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
    now = Date.now
}) {
    // Separate application integration gate.
    if (env.PAYABLE_APPLICATION_ENABLED !== 'true') {
        throw applicationError('GATEWAY_UNAVAILABLE');
    }

    const config = readPayableConfig(env);

    if (!config.enabled || config.environment !== 'sandbox') {
        throw applicationError('GATEWAY_UNAVAILABLE');
    }

    const recovery = createGatewayRecovery({
        models,
        enabled: true,
        now
    });

    const orchestration = createGatewayOrchestration({
        models, env, fetchImpl
    });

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
        allowRecovery = false
    ) {
        if (!validId(orderId)) {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        const order = await Order.findByPk(orderId, {
            transaction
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

    async function getCardPayment(order, transaction) {
        const payments = await Payment.findAll({
            where: { order_id: order.id },
            transaction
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

        // Older registered-customer orders may predate the email snapshot on
        // the order row. Use the authenticated order owner's current account
        // email rather than rejecting an otherwise eligible payment session.
        if (!customerEmail && order.customer_id != null) {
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

    async function createSession({ orderId, principal }) {
        const order = await authorizeOrder(orderId, principal);
        const payment = await getCardPayment(order);

        if (
            order.status !== 'pending' ||
            order.payment_status !== 'unpaid' ||
            payment.payment_status !== 'pending' ||
            amountMinorUnits(payment.amount) !==
                amountMinorUnits(order.total_amount)
        ) {
            throw applicationError('PAYMENT_UNAVAILABLE');
        }

        const customerDetails = await trustedDetails(order);

        // Orchestration repeats financial eligibility checks
        // under database locks before dispatch.
        try {
            return await orchestration.createSession({
                paymentId: payment.id,
                customerDetails
            });
        } catch {
            throw applicationError('PAYMENT_REVIEW_REQUIRED');
        }
    }

    async function getStatus({ orderId, principal }) {
        return models.sequelize.transaction({
            isolationLevel: 'REPEATABLE READ'
        }, async transaction => {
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
                    payment_id: payment.id
                },
                attributes: [
                    'order_id',
                    'provider',
                    'environment',
                    'status',
                    'provenance',
                    'merchant_invoice_ref',
                    'expected_amount',
                    'currency',
                    'provider_transaction_id'
                ],
                limit: 2,
                transaction
            });

            let gatewayStatus = 'not_started';

            try {
                const amount = amountMinorUnits(payment.amount);
                const total = amountMinorUnits(order.total_amount);

                if (
                    amount <= 0n ||
                    amount !== total ||
                    attempts.length > 1
                ) {
                    gatewayStatus = 'needs_reconciliation';
                } else if (attempts.length === 1) {
                    const attempt = attempts[0];

                    if (
                        String(attempt.order_id) !== String(order.id) ||
                        attempt.provider !== 'payable' ||
                        attempt.environment !== 'sandbox' ||
                        attempt.currency !== 'LKR' ||
                        amountMinorUnits(attempt.expected_amount) !== amount
                    ) {
                        gatewayStatus = 'needs_reconciliation';
                    } else {
                        gatewayStatus = attempt.status;
                        if (require('../config/stagingEnvironment').requiresStagingProtection(env)) {
                            const conflicts = await models.sequelize.query(
                                `SELECT 1 FROM gateway_reconciliation r JOIN gateway_payment_evidence e
                                 ON e.provider = r.provider AND e.environment = r.environment AND e.event_digest = r.event_digest
                                 WHERE r.evidence_kind = 'payment' AND e.provider = 'payable' AND e.environment = 'sandbox'
                                 AND e.merchant_invoice_ref = :invoice LIMIT 1`,
                                { type: 'SELECT', replacements: { invoice: attempt.merchant_invoice_ref }, transaction, logging: false }
                            );
                            if (conflicts.length || attempt.provenance !== 'payable_sdk_sandbox') gatewayStatus = 'needs_reconciliation';
                        }

                        if (gatewayStatus === 'confirmed') {
                            const financialStates = [
                                'paid',
                                'partially_refunded',
                                'refunded'
                            ];

                            if (
                                !financialStates.includes(
                                    payment.payment_status
                                ) ||
                                payment.payment_status !==
                                    order.payment_status ||
                                !attempt.provider_transaction_id ||
                                payment.transaction_reference !==
                                    attempt.provider_transaction_id
                            ) {
                                gatewayStatus = 'needs_reconciliation';
                            }
                        }
                    }
                }

                if (
                    gatewayStatus !== 'confirmed' &&
                    (
                        payment.payment_status !== 'pending' ||
                        order.payment_status !== 'unpaid' ||
                        order.status !== 'pending'
                    )
                ) {
                    gatewayStatus = 'needs_reconciliation';
                }
            } catch {
                gatewayStatus = 'needs_reconciliation';
            }

            return {
                orderId: String(order.id),
                orderStatus: order.status,
                paymentStatus: payment.payment_status,
                orderPaymentStatus: order.payment_status,
                gatewayStatus
            };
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
            if (payableSandboxSettlementEnabled(env)) {
                const settlement = require('./gatewaySettlementService').createGatewaySettlement({ models, env });
                const result = await settlement.settle(stored.digest);
                return { accepted: true, settled: result.status === 'settled', settlementStatus: result.status };
            }
            return { accepted: true, settled: false, settlementStatus: 'disabled' };
        } catch {
            throw applicationError('WEBHOOK_NOT_ACCEPTED');
        }
    }

    return Object.freeze({
        createSession,
        getStatus,
        issueRecovery,
        ingestWebhook
    });
}

module.exports = { createGatewayApplication };
