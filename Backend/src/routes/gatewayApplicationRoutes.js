'use strict';

const express = require('express');
const { trace: webhookTrace } =
    require('../utils/payableWebhookDiagnostics');
const { rateLimit } = require('express-rate-limit');

function createGatewayApplicationRouter({
    application,
    customerAuth,
    enabled = false,
    stagingAvailability = false,
    checkoutEnabled = enabled,
    requestLimit = 60,
    recoveryIssueLimit = 10
} = {}) {
    const router = express.Router();

    if (stagingAvailability) {
        router.get('/availability', (_req, res) => {
            res.set('Cache-Control', 'no-store').json({ card: enabled === true && checkoutEnabled === true });
        });
    }

    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');

        if (enabled !== true) {
            return res.status(503).json({
                code: 'GATEWAY_UNAVAILABLE'
            });
        }

        return next();
    });

    if (enabled !== true) {
        return router;
    }

    if (!application || typeof customerAuth !== 'function') {
        throw new Error('Gateway dependencies required');
    }

    function limiter(limit) {
        if (!Number.isInteger(limit) || limit < 1) {
            throw new Error('Invalid gateway rate limit');
        }

        return rateLimit({
            windowMs: 60 * 1000,
            limit,
            standardHeaders: 'draft-8',
            legacyHeaders: false,
            handler: (req, res) => {
                return res.status(429).json({
                    code: 'GATEWAY_RATE_LIMITED'
                });
            }
        });
    }

    const customerLimiter = limiter(requestLimit);
    const guestLimiter = limiter(requestLimit);
    const recoveryLimiter = limiter(requestLimit);
    const issueLimiter = limiter(recoveryIssueLimit);
    const verificationLimiter = limiter(10);

    router.use('/customer', customerLimiter);
    router.use('/guest', guestLimiter);
    router.use('/recovery', recoveryLimiter);

    function recoveryPrincipal(req) {
        return {
            type: 'recovery',
            token: req.get('X-Gateway-Recovery-Token')
        };
    }

    function customerPrincipal(req) {
        return {
            type: 'customer',
            customerId: req.customer?.id
        };
    }

    function guestPrincipal(req) {
        return {
            type: 'guest',
            token: req.get('X-Guest-Checkout-Token')
        };
    }

    function handleError(res, error) {
        const statuses = {
            ORDER_UNAVAILABLE: 404,
            PAYMENT_UNAVAILABLE: 409,
            PAYMENT_REVIEW_REQUIRED: 409,
            ORDER_TERMS_REVIEW_REQUIRED: 409,
            RESERVED_STOCK_UNAVAILABLE: 409,
            REQUOTE_REQUIRED: 409,
            TERMINAL_RETRY_UNAVAILABLE: 409,
            ADDRESS_UNAVAILABLE: 422,
            CUSTOMER_DETAILS_REQUIRED: 422,
            GATEWAY_UNAVAILABLE: 503
        };

        const code = error?.code;

        if (
            typeof code === 'string' &&
            Object.hasOwn(statuses, code)
        ) {
            return res.status(statuses[code]).json({ code });
        }

        return res.status(503).json({
            code: 'GATEWAY_REQUEST_UNAVAILABLE'
        });
    }

    function orderHandler(operation, principalFor) {
        return async (req, res) => {
            try {
                const result = await application[operation]({
                    orderId: req.params.orderId,
                    principal: principalFor(req),
                    ...(operation === 'createSession' && req.body?.replacementAttemptId !== undefined
                        ? { replacementAttemptId: req.body.replacementAttemptId } : {})
                });

                return res.status(200).json(result);
            } catch (error) {
                return handleError(res, error);
            }
        };
    }

    router.post(
        '/customer/orders/:orderId/session',
        customerAuth,
        orderHandler('createSession', customerPrincipal)
    );

    router.post(
        '/customer/orders/:orderId/resume',
        customerAuth,
        (_req, res, next) => checkoutEnabled === true
            ? next() : res.status(503).json({ code: 'GATEWAY_UNAVAILABLE' }),
        orderHandler('resumeSession', customerPrincipal)
    );

    router.get(
        '/customer/orders/:orderId/status',
        customerAuth,
        orderHandler('getStatus', customerPrincipal)
    );

    router.post(
        '/guest/orders/:orderId/session',
        orderHandler('createSession', guestPrincipal)
    );

    router.get(
        '/guest/orders/:orderId/status',
        orderHandler('getStatus', guestPrincipal)
    );

    router.post(
        '/guest/orders/:orderId/recovery',
        issueLimiter,
        orderHandler('issueRecovery', guestPrincipal)
    );

    router.get(
        '/recovery/orders/:orderId/status',
        orderHandler('getStatus', recoveryPrincipal)
    );

    router.post(
        '/customer/orders/:orderId/verify',
        customerAuth,
        verificationLimiter,
        orderHandler('verifyPayment', customerPrincipal)
    );

    router.post(
        '/guest/orders/:orderId/verify',
        verificationLimiter,
        orderHandler('verifyPayment', guestPrincipal)
    );

    router.post('/webhooks/payment', async (req, res) => {
        if (!req.is('application/json')) {
            webhookTrace('CONTENT_TYPE_REJECTED');
            return res.status(415).json({
                code: 'UNSUPPORTED_CONTENT_TYPE'
            });
        }

        try {
            const { parsePayableWebhook } =
                require('../services/payableWebhookParser');

            let payload;

            try {
                payload = parsePayableWebhook(
                    req.payableRawBody,
                    req.payableBodyEncoding
                );
            } catch (error) {
                webhookTrace('JSON_PARSE_FAILED');
                throw error;
            }

            webhookTrace('WEBHOOK_PARSED');

            const result = await application.ingestWebhook(payload);

            if (result?.accepted !== true) {
                throw new Error('Webhook not accepted');
            }

            return res.status(200).json({
                Status: 200
            });
        } catch {
            // Do not acknowledge failed evidence persistence.
            // Provider retry semantics still require verification.
            return res.status(503).json({
                code: 'WEBHOOK_NOT_ACCEPTED'
            });
        }
    });

    return router;
}

module.exports = { createGatewayApplicationRouter };
