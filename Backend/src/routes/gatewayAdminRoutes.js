'use strict';

const express = require('express');

function createGatewayAdminRouter({
    service,
    authenticate,
    requirePermission,
    enabled = false
} = {}) {
    const router = express.Router();

    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');

        if (enabled !== true) {
            return res.status(503).json({
                code: 'GATEWAY_ADMIN_UNAVAILABLE'
            });
        }

        return next();
    });

    if (enabled !== true) {
        return router;
    }

    if (
        !service ||
        typeof authenticate !== 'function' ||
        typeof requirePermission !== 'function'
    ) {
        throw new Error('Admin dependencies required');
    }

    router.use(
        authenticate,
        requirePermission('payments.view')
    );

    function handleError(res, error) {
        const statuses = {
            INVALID_IDENTIFIER: 400,
            INVALID_FILTER: 400,
            PAYMENT_UNAVAILABLE: 404,
            FINANCIAL_REVIEW_REQUIRED: 409,
            INVALID_EVIDENCE: 400,
            EVIDENCE_UNAVAILABLE: 409,
            RECOVERY_RATE_LIMITED: 429,
            RECOVERY_UNAVAILABLE: 503
        };

        const code = error?.code;

        if (
            typeof code === 'string' &&
            Object.hasOwn(statuses, code)
        ) {
            return res.status(statuses[code]).json({
                code
            });
        }

        return res.status(503).json({
            code: 'GATEWAY_ADMIN_REQUEST_UNAVAILABLE'
        });
    }

    router.get('/payments/:paymentId', async (req, res) => {
        try {
            const result =
                await service.getPaymentOverview(
                    req.params.paymentId
                );

            return res.json(result);
        } catch (error) {
            return handleError(res, error);
        }
    });

    router.get('/reconciliation', async (req, res) => {
        try {
            const raw = req.query.limit ?? '50';

            if (
                typeof raw !== 'string' ||
                !/^[1-9][0-9]{0,2}$/.test(raw)
            ) {
                return res.status(400).json({
                    code: 'INVALID_FILTER'
                });
            }

            const result =
                await service.getReconciliationQueue({
                    environment:
                        req.query.environment ?? 'sandbox',
                    limit: Number(raw)
                });

            return res.json(result);
        } catch (error) {
            return handleError(res, error);
        }
    });

    router.post(
        '/payment-evidence/:digest/recover',
        requirePermission('payments.update'),
        async (req, res) => {
            try {
                const result = await service.recoverPaymentEvidence({
                    digest: req.params.digest,
                    adminId: req.user?.id
                });
                return res.json(result);
            } catch (error) {
                return handleError(res, error);
            }
        }
    );

    // Other financial write endpoints remain unavailable.
    router.use((req, res) => {
        return res.status(404).json({
            code: 'GATEWAY_ADMIN_OPERATION_UNAVAILABLE'
        });
    });

    return router;
}

module.exports = { createGatewayAdminRouter };
