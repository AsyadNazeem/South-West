'use strict';

const { randomUUID, randomBytes } = require('node:crypto');
const { readPayableConfig } = require('../config/payableConfig');
const { createPayableService } = require('./payableService');
const { createPayableSdkService } = require('./payableSdkService');
const { payableSandboxEnabled } = require('../config/payableSandboxGate');
const { gatewayLifecycle } = require('./gatewayLifecycleService');
const { amountMinorUnits } = require('../utils/paymentAmount');

const safeErrors = new Set([
    'TIMEOUT',
    'HTTP_ERROR',
    'NETWORK_ERROR',
    'INVALID_RESPONSE',
    'EXPIRED_TOKEN'
]);

// Development-only internal boundary.
// Explicit injected transport is required.
// No public routes or default network transport.
function createGatewayOrchestration({
    models,
    env = {},
    fetchImpl
}) {
    const config = readPayableConfig(env);

    if (!config.enabled) {
        throw new Error('Gateway disabled');
    }

    if (config.environment !== 'sandbox') {
        throw new Error('Only sandbox orchestration is supported');
    }

    if (typeof fetchImpl !== 'function') {
        throw new Error('Explicit transport required');
    }

    const useSdk = payableSandboxEnabled(env);

    const client = useSdk
        ? createPayableSdkService({ env, fetchImpl })
        : createPayableService({ env, fetchImpl });

    const lifecycle = gatewayLifecycle(models, {
        provider: 'payable',
        environment: 'sandbox'
    });

    const {
        sequelize,
        Order,
        Payment,
        GatewayPaymentAttempt: Attempt
    } = models;

    async function reserve(paymentId) {
        return sequelize.transaction(async transaction => {
            const candidate = await Payment.findByPk(paymentId, {
                transaction
            });

            if (!candidate) {
                throw new Error('Payment not found');
            }

            // Serialize all orchestration requests for this order.
            const order = await Order.findByPk(candidate.order_id, {
                transaction,
                lock: transaction.LOCK.UPDATE
            });

            const payment = await Payment.findByPk(paymentId, {
                transaction,
                lock: transaction.LOCK.UPDATE
            });

            if (!order || !payment ||
                String(payment.order_id) !== String(order.id)) {
                throw new Error('Invalid payment order');
            }

            if (
                order.order_type !== 'online' ||
                order.status !== 'pending' ||
                order.payment_status !== 'unpaid' ||
                payment.payment_method !== 'card' ||
                payment.payment_status !== 'pending'
            ) {
                throw new Error('Ineligible gateway order or payment');
            }

            const amount = amountMinorUnits(payment.amount);

            if (
                amount !== amountMinorUnits(order.total_amount) ||
                amount > 999999999999999n
            ) {
                throw new Error('Payment amount mismatch');
            }

            const payments = await Payment.findAll({
                where: { order_id: order.id },
                transaction,
                lock: transaction.LOCK.UPDATE
            });

            if (payments.length !== 1 ||
                String(payments[0].id) !== String(payment.id)) {
                throw new Error('Order requires payment reconciliation');
            }

            // Conservative first-session-only policy.
            // Even terminal attempts block another dispatch.
            // A future reconciliation workflow may release this hold.
            const previous = await Attempt.findOne({
                where: { order_id: order.id },
                transaction,
                lock: transaction.LOCK.UPDATE
            });

            if (previous) {
                throw new Error('Existing attempt requires reconciliation');
            }

            const expectedAmount =
                String(amount / 100n) + '.' +
                String(amount % 100n).padStart(2, '0');

            return Attempt.create({
                provider: 'payable',
                environment: 'sandbox',
                provenance: useSdk ? 'payable_sdk_sandbox' : 'synthetic_test',
                payment_id: payment.id,
                order_id: order.id,
                merchant_invoice_ref: useSdk
                    ? 'SW' + randomBytes(6).toString('hex')
                    : randomUUID(),
                expected_amount: expectedAmount,
                currency: 'LKR',
                status: 'session_requested'
            }, { transaction });
        });
    }

    async function createSession({ paymentId, customerDetails }) {
        if (!customerDetails || typeof customerDetails !== 'object') {
            throw new Error('Missing trusted customer details');
        }

        const fields = [
            'logoUrl',
            'orderDescription',
            'customerFirstName',
            'customerLastName',
            'customerMobilePhone',
            'customerEmail',
            'billingAddressStreet',
            'billingAddressCity',
            'billingAddressCountry',
            'billingAddressPostcodeZip'
        ];

        const input = {};

        for (const field of fields) {
            const value = customerDetails[field];

            if (typeof value !== 'string' || !value.trim()) {
                throw new Error('Missing required session field');
            }

            input[field] = value;
        }

        const logo = new URL(input.logoUrl);

        if (logo.protocol !== 'https:' ||
            logo.username || logo.password || logo.hash ||
            logo.origin !== config.originDomain) {
            throw new Error('Invalid session logo URL');
        }

        const attempt = await reserve(paymentId);

        try {
            const sessionInput = {
                ...input,
                invoiceId: attempt.merchant_invoice_ref,
                amount: attempt.expected_amount
            };

            const session = useSdk
                ? await client.createSession(sessionInput)
                : await client.createHostedPaymentSession(sessionInput);

            // uid is not assumed to be a settlement order ID.
            await lifecycle.advanceAttempt(
                attempt.id,
                'awaiting_payment'
            );

            return {
                attemptId: String(attempt.id),
                status: 'awaiting_payment',
                paymentPage: session.paymentPage
            };
        } catch (error) {
            const code = safeErrors.has(error.code)
                ? error.code
                : 'INVALID_RESPONSE';

            try {
                await lifecycle.advanceAttempt(
                    attempt.id,
                    'unknown',
                    { errorCode: code }
                );
            } catch {
                // If persistence fails, the original durable
                // reservation still blocks another dispatch.
            }

            throw Object.assign(
                new Error('Gateway outcome requires reconciliation'),
                { code: 'RECONCILIATION_REQUIRED' }
            );
        }
    }

    return Object.freeze({ createSession });
}

module.exports = { createGatewayOrchestration };
