'use strict';

const { payableLiveCheckoutEnabled } = require('../config/payableLiveGate');


const { verifyPayableLiveDatabaseIdentity } =
    require('../config/payableLiveDatabaseIdentity');

const { randomUUID, randomBytes } = require('node:crypto');
const { readGatewayPaymentConfig } = require('../config/payableConfig');
const { createPayableService } = require('./payableService');
const { createPayableSdkService } = require('./payableSdkService');
const { payableTransport } = require('../config/payableTransport');
const { gatewayLifecycle } = require('./gatewayLifecycleService');
const { amountMinorUnits } = require('../utils/paymentAmount');
const { isolatedReplacementEnabled } = require('./gatewayReplacement');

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
    fetchImpl,
    allowSyntheticReplacement = false
}) {
    const config = readGatewayPaymentConfig(env);

    if (!config.enabled) {
        throw new Error('Gateway disabled');
    }

    if (config.environment !== 'sandbox' &&
        !payableLiveCheckoutEnabled(env)) {
        throw new Error('Only sandbox orchestration is supported');
    }

    if (typeof fetchImpl !== 'function') {
        throw new Error('Explicit transport required');
    }

    const staging = require('../config/stagingEnvironment')
        .requiresStagingProtection(env);

    const useSdk = payableTransport(env) === 'jsdk';
    const live = config.environment === 'live';

    if (live && staging) {
        throw new Error('LIVE_TRANSPORT_NOT_AUTHORIZED');
    }
    const genuineDirect = !useSdk && staging &&
        require('../config/payableStagingSdkGate').payableStagingDirectApiEnabled(env);
    const replacementEnabled = allowSyntheticReplacement && !live && !useSdk && !staging &&
        fetchImpl !== globalThis.fetch && isolatedReplacementEnabled(env);

    if ((staging && !useSdk && !genuineDirect) || (!live && !staging && !useSdk && fetchImpl === globalThis.fetch)) {
        throw new Error('STAGING_SDK_REQUIRED');
    }

    const client = useSdk
        ? createPayableSdkService({ env, fetchImpl })
        : createPayableService({ env, fetchImpl, checkout: true });

    const lifecycle = gatewayLifecycle(models, {
        provider: 'payable',
        environment: config.environment,
        verifyTransaction: live
            ? transaction => verifyPayableLiveDatabaseIdentity(
                models.sequelize, env, transaction)
            : staging ? transaction => require('../config/stagingDatabaseIdentity')
            .verifyStagingDatabaseIdentity(models.sequelize, env, transaction) : undefined
    });

    const {
        sequelize,
        Order,
        Payment,
        GatewayPaymentAttempt: Attempt
    } = models;

    async function reserve(paymentId, details, validateDispatch) {
        return sequelize.transaction(async transaction => {
            if (live) {
                await verifyPayableLiveDatabaseIdentity(
                    sequelize, env, transaction);
            }
            if (staging) await require('../config/stagingDatabaseIdentity')
                .verifyStagingDatabaseIdentity(sequelize, env, transaction);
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
                !(payment.payment_status === 'pending' ||
                    (replacementEnabled && ['failed', 'cancelled'].includes(payment.payment_status)))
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

            const previous = await Attempt.findOne({
                where: { order_id: order.id },
                transaction,
                lock: transaction.LOCK.UPDATE
            });

            if (previous && (!replacementEnabled || !validateDispatch)) {
                throw new Error('Existing attempt requires reconciliation');
            }
            const decision = await validateDispatch?.({ order, payment, transaction });
            if ((previous && decision !== 'dispatch_replacement') || payment.payment_status !== 'pending') {
                throw new Error('Existing attempt requires reconciliation');
            }

            const expectedAmount =
                String(amount / 100n) + '.' +
                String(amount % 100n).padStart(2, '0');

            // Keep genuine provider references compact while preserving
            // existing JSDK and isolated synthetic reference formats.
            const invoiceId = (genuineDirect || live)
                ? 'SW' + randomBytes(9).toString('hex')
                : useSdk
                    ? 'SW' + randomBytes(6).toString('hex')
                    : randomUUID();
            if (useSdk) client.buildPayload({ ...details, invoiceId, amount: expectedAmount });
            return Attempt.create({
                provider: 'payable',
                environment: config.environment,
                provenance: live
                    ? 'live_provider'
                    : useSdk
                        ? 'payable_sdk_sandbox'
                        : genuineDirect
                            ? 'payable_direct_sandbox'
                            : 'synthetic_test',
                payment_id: payment.id,
                order_id: order.id,
                merchant_invoice_ref: invoiceId,
                expected_amount: expectedAmount,
                currency: 'LKR',
                status: 'session_requested'
            }, { transaction });
        });
    }

    async function createSession({ paymentId, customerDetails, validateDispatch }) {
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
            logo.origin !== config.originDomain || logo.search ||
            ((staging || live) && input.logoUrl !== env.PAYABLE_LOGO_URL)) {
            throw new Error('Invalid session logo URL');
        }

        if (live) {
            await verifyPayableLiveDatabaseIdentity(sequelize, env);
        }
        if (staging) {
            await require('../config/stagingDatabaseIdentity')
                .verifyStagingDatabaseIdentity(sequelize, env);
        }

        if (replacementEnabled) {
            await require('./gatewaySettlementService').assertDisposableDatabase(sequelize);
        }
        if (genuineDirect || live) {
            require('./gatewaySessionCrypto').readKey(env);
        }

        let attempt;
        try {
            attempt = await reserve(paymentId, input, validateDispatch);
        } catch (error) {
            const cause = error?.original || error?.parent;
            if (!replacementEnabled || cause?.code !== 'ER_LOCK_DEADLOCK' || Number(cause.errno) !== 1213) throw error;
            // MySQL rolled back the managed transaction. No hosted request has been sent.
            attempt = await reserve(paymentId, input, validateDispatch);
        }

        let sessionStage = 'PRE_DISPATCH';

        try {
            const sessionInput = {
                ...input,
                invoiceId: attempt.merchant_invoice_ref,
                amount: attempt.expected_amount
            };

            if (live) {
                await verifyPayableLiveDatabaseIdentity(sequelize, env);
            }
            if (staging) {
                await require('../config/stagingDatabaseIdentity')
                    .verifyStagingDatabaseIdentity(sequelize, env);
            }

            sessionStage = 'PROVIDER_REQUEST';

            const session = useSdk
                ? await client.createSession(sessionInput)
                : await client.createHostedPaymentSession(sessionInput);

            sessionStage = 'SESSION_PERSISTENCE';

            // uid is not assumed to be a settlement order ID.
            if (genuineDirect || live) {
                const persisted = await lifecycle.persistDirectSession(
                    attempt.id, session, env
                );

                if (persisted.status === 'confirmed') {
                    return {
                        attemptId: String(attempt.id),
                        status: 'confirmed'
                    };
                }
            } else {
                await lifecycle.advanceAttempt(
                    attempt.id,
                    'awaiting_payment'
                );
            }

            return {
                attemptId: String(attempt.id),
                status: 'awaiting_payment',
                paymentPage: session.paymentPage
            };
        } catch (error) {
            if (live && useSdk) {
                try {
                    console.warn('[PAYABLE_JSDK_DIAG]', JSON.stringify({
                        event: 'ORCHESTRATION_FAILED',
                        stage: sessionStage,
                        invoiceRef: /^SW[0-9a-f]{18}$/.test(attempt.merchant_invoice_ref)
                            ? attempt.merchant_invoice_ref : 'redacted'
                    }));
                } catch {
                    // Preserve the original payment failure.
                }
            }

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
