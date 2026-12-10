'use strict';

const express = require('express');

function createGatewayApplicationRouter({
    application,
    customerAuth,
    enabled = false
} = {}) {
    const router = express.Router();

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
                    principal: principalFor(req)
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

    router.post('/webhooks/payment', async (req, res) => {
        if (!req.is('application/json')) {
            return res.status(415).json({
                code: 'UNSUPPORTED_CONTENT_TYPE'
            });
        }

        try {
            await application.ingestWebhook(req.body);

            return res.status(200).json({
                accepted: true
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
