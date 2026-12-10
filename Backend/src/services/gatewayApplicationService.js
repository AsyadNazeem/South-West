'use strict';

const { createHash } = require('node:crypto');
const { readPayableConfig } = require('../config/payableConfig');
const { createGatewayOrchestration } = require('./gatewayOrchestrationService');
const { createGatewayPaymentEvidence } = require('./gatewayPaymentEvidenceService');
const { amountMinorUnits } = require('../utils/paymentAmount');

function applicationError(code) {
    return Object.assign(new Error(code), { code });
}

function validId(value) {
    return /^[1-9][0-9]{0,19}$/.test(String(value ?? ''));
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

    async function authorizeOrder(orderId, principal) {
        if (!validId(orderId)) {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        const order = await Order.findByPk(orderId);

        if (!order || order.order_type !== 'online') {
            throw applicationError('ORDER_UNAVAILABLE');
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
            where: { token_hash: tokenHash }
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
            }
        });

        if (!record) {
            throw applicationError('ORDER_UNAVAILABLE');
        }

        return order;
    }

    async function getCardPayment(order) {
        const payments = await Payment.findAll({
            where: { order_id: order.id }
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
            customerEmail: order.customer_email,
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
        const order = await authorizeOrder(orderId, principal);
        const payment = await getCardPayment(order);

        const attempts = await GatewayPaymentAttempt.findAll({
            where: {
                order_id: order.id,
                payment_id: payment.id,
                provider: 'payable',
                environment: 'sandbox'
            },
            attributes: ['status']
        });

        return {
            orderId: String(order.id),
            orderStatus: order.status,
            paymentStatus: payment.payment_status,
            orderPaymentStatus: order.payment_status,
            gatewayStatus: attempts.length > 1
                ? 'needs_reconciliation'
                : attempts[0]?.status || 'not_started'
        };
    }

    async function ingestWebhook(data) {
        // Never settle from a browser redirect or unsigned data.
        // Numeric field coercion is deliberately unsupported.
        try {
            await evidence.ingest(data);
            return { accepted: true };
        } catch {
            throw applicationError('WEBHOOK_NOT_ACCEPTED');
        }
    }

    return Object.freeze({
        createSession,
        getStatus,
        ingestWebhook
    });
}

module.exports = { createGatewayApplication };
