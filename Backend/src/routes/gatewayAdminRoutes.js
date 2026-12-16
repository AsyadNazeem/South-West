'use strict';

const express = require('express');

function createGatewayAdminRouter({
    service,
    authenticate,
    requirePermission,
    enabled = false,
    terminalRecoveryEnabled = false,
    terminalRecoveryOnly = false,
    stagingReadOnly = false,
    liveOperationsOnly = false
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
            INVALID_REFUND_REQUEST: 400,
            REFUND_EXCEEDS_BALANCE: 409,
            REFUND_IDEMPOTENCY_CONFLICT: 409,
            REFUND_STATE_CONFLICT: 409,
            REFUND_OPERATOR_CONFLICT: 403,
            INVALID_NOTIFICATION_RETRY: 400,
            NOTIFICATION_RETRY_BLOCKED: 409,
            NOTIFICATION_RETRY_CONFLICT: 409,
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
                code,
                ...(code === 'NOTIFICATION_RETRY_BLOCKED' ? { reason: error.reason } : {})
            });
        }

        return res.status(503).json({
            code: 'GATEWAY_ADMIN_REQUEST_UNAVAILABLE'
        });
    }

    if (terminalRecoveryEnabled && !liveOperationsOnly) {
        router.post(
            '/payment-evidence/:digest/release-terminal-failure',
            requirePermission('payments.update'),
            async (req, res) => {
                try {
                    return res.json(await service.releaseTerminalFailure({
                        digest: req.params.digest,
                        adminId: req.user?.id
                    }));
                } catch (error) {
                    return handleError(res, error);
                }
            }
        );
    }

    if (stagingReadOnly || liveOperationsOnly) {
        const sections = new Set([
            'overview',
            'transactions',
            'attempts',
            'unresolved',
            'reconciliation',
            'refunds',
            'notifications',
            'audit',
            'integration'
        ]);

        router.get('/operations/payment/:paymentId', async (req, res) => {
            try {
                return res.json(await service.operations.detail(
                    req.params.paymentId
                ));
            } catch (error) {
                return handleError(res, error);
            }
        });

        router.get('/operations/:section', async (req, res) => {
            if (!sections.has(req.params.section)) {
                return res.status(404).json({
                    code: 'GATEWAY_ADMIN_OPERATION_UNAVAILABLE'
                });
            }

            try {
                return res.json(await service.operations.list(
                    req.params.section, req.query
                ));
            } catch (error) {
                return handleError(res, error);
            }
        });

        if (liveOperationsOnly) {
            router.get('/payments/:paymentId', async (req, res) => {
                try {
                    return res.json(await service.getPaymentOverview(req.params.paymentId));
                } catch (error) { return handleError(res, error); }
            });
            router.get('/reconciliation', async (req, res) => {
                try {
                    const raw = req.query.limit ?? '50';
                    if ((req.query.environment ?? 'live') !== 'live' ||
                        typeof raw !== 'string' || !/^[1-9][0-9]{0,2}$/.test(raw)) {
                        return res.status(400).json({ code: 'INVALID_FILTER' });
                    }
                    return res.json(await service.getReconciliationQueue({
                        environment: 'live', limit: Number(raw)
                    }));
                } catch (error) { return handleError(res, error); }
            });
            router.post('/operations/reconciliation/:caseId/review',
                requirePermission('payments.update'), async (req, res) => {
                    try {
                        return res.json(await service.operations.review(
                            req.params.caseId, req.user?.id, req.body
                        ));
                    } catch (error) { return handleError(res, error); }
                });
        }
        router.use((_req, res) => res.status(403).json({
            code: liveOperationsOnly ? 'GATEWAY_LIVE_FINANCIAL_ACTION_DISABLED' : 'GATEWAY_STAGING_READ_ONLY'
        }));

        return router;
    }

    if (terminalRecoveryOnly) return router;

    if (service.notificationRetry) {
        const handle = action => async (req, res) => {
            try {
                return res.json(await service.notificationRetry[action]({
                    paymentId: req.params.paymentId, operatorId: req.user?.id, input: req.body
                }));
            } catch (error) {
                return handleError(res, error);
            }
        };
        router.get('/notification-retries/:paymentId', handle('context'));
        router.post('/notification-retries/:paymentId', requirePermission('payments.update'), handle('schedule'));
    }

    if (service.refundWorkflow) {
        const handle = (method, action) => async (req, res) => {
            try {
                return res.json(await service.refundWorkflow[method]({
                    paymentId: req.params.paymentId, refundId: req.params.refundId, operatorId: req.user?.id,
                    input: req.body, action, confirmed: req.body?.confirmed
                }));
            } catch (error) {
                return handleError(res, error);
            }
        };
        router.get('/refund-workflow/payments/:paymentId', handle('context'));
        router.post('/refund-workflow/payments/:paymentId', requirePermission('payments.create'), handle('request'));
        const approve = requirePermission('payments.update');
        for (const action of ['approve', 'reject', 'prepare']) {
            router.post('/refund-workflow/requests/:refundId/' + action, approve, handle('decide', action));
        }
        router.post('/refund-workflow/requests/:refundId/withdraw',
            requirePermission('payments.create'), handle('decide', 'withdraw'));
    }

    if (service.operations) {
        const operation = handler => async (req, res) => {
            try {
                return res.json(await handler(req));
            } catch (error) {
                return handleError(res, error);
            }
        };

        router.get('/operations/payment/:paymentId', operation(req =>
            service.operations.detail(req.params.paymentId)));
        router.get('/operations/:section', operation(req =>
            service.operations.list(req.params.section, req.query)));
        router.post('/operations/reconciliation/:caseId/review', requirePermission('payments.update'),
            operation(req => service.operations.review(req.params.caseId, req.user?.id, req.body)));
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
