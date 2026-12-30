'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const {
    createGatewayAdminRouter
} = require('../routes/gatewayAdminRoutes');

const {
    payableStagingAdminReadOnlyEnabled
} = require('../config/payableStagingAdminGate');

const sections = [
    'overview',
    'transactions',
    'attempts',
    'unresolved',
    'reconciliation',
    'refunds',
    'notifications',
    'audit',
    'integration'
];

const env = {
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    PAYABLE_STAGING_ADMIN_READONLY_ENABLED: 'true',
    PAYABLE_STAGING_SDK_ENABLED: 'true',
    PAYABLE_ENABLED: 'true',
    PAYABLE_APPLICATION_ENABLED: 'true',
    PAYABLE_SDK_ENABLED: 'true',
    PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true',
    PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_LIVE_ENABLED: 'false',
    PAYABLE_ADMIN_ENABLED: 'false',
    PAYABLE_TEST_ACTUAL_SETTLEMENT: 'false',
    SANDBOX_DISABLE_EMAILS: 'true',
    LOCAL_CARD_PREVIEW: 'false',
    CUSTOMER_APP_URL: 'https://staging.southwest.lk',
    PUBLIC_API_URL: 'https://api-staging.southwest.lk',
    PAYABLE_ORIGIN_DOMAIN: 'https://staging.southwest.lk',
    PAYABLE_RETURN_URL: 'https://staging.southwest.lk/payment-result',
    PAYABLE_WEBHOOK_URL: 'https://api-staging.southwest.lk/api/gateway/webhooks/payment',
    PAYABLE_BASE_URL: 'https://sandboxipgpayment.payable.lk',
    PAYABLE_CURRENCY: 'LKR',
    PAYABLE_SANDBOX_CALLBACK_ORIGIN: 'https://staging.southwest.lk',
    PAYABLE_LOGO_URL: 'https://staging.southwest.lk/SWLogo.png',
    PAYABLE_MERCHANT_KEY: 'fixture-key',
    PAYABLE_MERCHANT_TOKEN: 'fixture-token'
};

test('valid staging read-only configuration is enabled', () => {
    assert.equal(payableStagingAdminReadOnlyEnabled(env), true);
});

for (const [key, value] of [
    ['PAYABLE_STAGING_ADMIN_READONLY_ENABLED', undefined],
    ['PAYABLE_STAGING_ADMIN_READONLY_ENABLED', 'false'],
    ['PAYABLE_STAGING_ADMIN_READONLY_ENABLED', 'invalid'],
    ['APP_ENV', 'production'],
    ['DB_NAME', 'south_west'],
    ['DB_USER', 'root'],
    ['PAYABLE_LIVE_ENABLED', 'true'],
    ['PAYABLE_ADMIN_ENABLED', 'true'],
    ['PAYABLE_TEST_ACTUAL_SETTLEMENT', 'true'],
    ['SANDBOX_DISABLE_EMAILS', 'false'],
    ['PAYABLE_BUSINESS_KEY', 'fixture-business-key'],
    ['PAYABLE_STAGING_SDK_ENABLED', 'false']
]) {
    test(`read-only gate rejects ${key}=${value}`, () => {
        assert.equal(
            payableStagingAdminReadOnlyEnabled({
                ...env, [key]: value
            }),
            false
        );
    });
}

async function withServer(run) {
    const app = express();
    const calls = [];

    app.use(express.json());

    app.use(createGatewayAdminRouter({
        enabled: true,
        stagingReadOnly: true,
        terminalRecoveryOnly: true,
        terminalRecoveryEnabled: false,

        authenticate(req, res, next) {
            if (!req.headers.authorization) {
                return res.sendStatus(401);
            }

            req.user = { id: 1 };
            next();
        },

        requirePermission(permission) {
            assert.equal(permission, 'payments.view');

            return (req, res, next) => {
                if (req.headers.authorization !== 'Bearer allowed') {
                    return res.sendStatus(403);
                }
                next();
            };
        },

        service: {
            operations: {
                async list(section) {
                    calls.push(['list', section]);
                    return { section };
                },

                async detail(paymentId) {
                    calls.push(['detail', paymentId]);
                    return { paymentId };
                },

                async review() {
                    assert.fail('Mutation must not execute');
                }
            },

            async recoverPaymentEvidence() {
                assert.fail('Recovery must not execute');
            }
        }
    }));

    const server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => {
            resolve(instance);
        });
    });

    try {
        await run(
            `http://127.0.0.1:${server.address().port}`,
            calls
        );
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

const headers = {
    Authorization: 'Bearer allowed'
};

for (const section of sections) {
    test(`authorized staging read: ${section}`, async () => {
        await withServer(async (base, calls) => {
            const response = await fetch(
                `${base}/operations/${section}`,
                { headers }
            );

            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.deepEqual(await response.json(), { section });
            assert.deepEqual(calls, [['list', section]]);
        });
    });
}

test('payment detail is accessible', async () => {
    await withServer(async (base, calls) => {
        const response = await fetch(
            `${base}/operations/payment/123`,
            { headers }
        );

        assert.equal(response.status, 200);
        assert.deepEqual(calls, [['detail', '123']]);
    });
});

test('authentication and permissions remain mandatory', async () => {
    await withServer(async (base, calls) => {
        const url = `${base}/operations/overview`;

        assert.equal((await fetch(url)).status, 401);

        assert.equal((await fetch(url, {
            headers: { Authorization: 'Bearer denied' }
        })).status, 403);

        assert.equal(calls.length, 0);
    });
});

test('unknown operational sections are rejected', async () => {
    await withServer(async (base, calls) => {
        const response = await fetch(
            `${base}/operations/unknown`,
            { headers }
        );

        assert.equal(response.status, 404);
        assert.equal(calls.length, 0);
    });
});

for (const path of [
    '/operations/reconciliation/1/review',
    '/refund-workflow/payments/1',
    '/refund-workflow/requests/1/approve',
    '/refund-workflow/requests/1/reject',
    '/refund-workflow/requests/1/prepare',
    '/refund-workflow/requests/1/withdraw',
    '/notification-retries/1',
    '/payment-evidence/fixture/recover',
    '/payment-evidence/fixture/release-terminal-failure'
]) {
    test(`staging blocks POST ${path}`, async () => {
        await withServer(async (base, calls) => {
            const response = await fetch(base + path, {
                method: 'POST',
                headers
            });

            assert.equal(response.status, 403);
            assert.equal(calls.length, 0);
        });
    });
}

test('factory activates restricted staging administration', () => {
    const { createGatewayRouters } =
        require('../services/gatewayRouterFactory');

    const routers = createGatewayRouters({
        env,
        models: {
            sequelize: {
                config: {
                    database: 'southwes_staging',
                    username: 'southwes_stgapp',
                    host: 'localhost',
                    port: 3306
                },
                transaction() {
                    assert.fail('Unexpected database transaction');
                },
                query() {
                    assert.fail('Unexpected database query');
                }
            }
        },
        customerAuth: (_req, _res, next) => next(),
        authenticate: (_req, _res, next) => next(),
        requirePermission: () => (_req, _res, next) => next()
    });

    assert.equal(routers.customerEnabled, true);
    assert.equal(routers.adminEnabled, false);

    const paths = routers.admin.stack
        .filter(layer => layer.route)
        .map(layer => layer.route.path);

    assert.ok(paths.includes('/operations/:section'));
    assert.ok(paths.includes('/operations/payment/:paymentId'));
    assert.equal(paths.length, 2);
});

test('factory keeps staging administration disabled without opt-in', () => {
    const { createGatewayRouters } =
        require('../services/gatewayRouterFactory');

    const routers = createGatewayRouters({
        env: {
            ...env,
            PAYABLE_STAGING_ADMIN_READONLY_ENABLED: 'false'
        },
        models: {
            sequelize: {
                config: {
                    database: 'southwes_staging',
                    username: 'southwes_stgapp',
                    host: 'localhost',
                    port: 3306
                },
                transaction() {
                    assert.fail('Unexpected database transaction');
                },
                query() {
                    assert.fail('Unexpected database query');
                }
            }
        },
        customerAuth: (_req, _res, next) => next()
    });

    assert.equal(routers.adminEnabled, false);
    assert.equal(
        routers.admin.stack.filter(layer => layer.route).length,
        0
    );
});

test('startup validates the staging read-only flag', () => {
    const {
        assertStagingRuntimeConfiguration,
        STAGING_RUNTIME
    } = require('../config/stagingEnvironment');

    const runtime = {
        ...env,
        CUSTOMER_FRONTEND_URL: STAGING_RUNTIME.customerOrigin,
        ADMIN_APP_URL: STAGING_RUNTIME.adminOrigin,
        PUBLIC_SITE_URL: STAGING_RUNTIME.customerOrigin,
        FILE_BASE_URL: STAGING_RUNTIME.apiOrigin,
        UPLOAD_ROOT: STAGING_RUNTIME.uploadRoot,
        WARRANTY_STORAGE: STAGING_RUNTIME.warrantyStorage,
        CORS_ORIGINS: [
            STAGING_RUNTIME.customerOrigin,
            STAGING_RUNTIME.adminOrigin
        ].join(','),
        WARRANTY_VIDEO_ENABLED: 'false'
    };

    assert.equal(
        assertStagingRuntimeConfiguration(runtime),
        true
    );

    assert.throws(() => assertStagingRuntimeConfiguration({
        ...runtime,
        PAYABLE_STAGING_ADMIN_READONLY_ENABLED: 'invalid'
    }), /STAGING_INVALID_ADMIN_READ_ONLY_CONFIGURATION/);

    assert.throws(() => assertStagingRuntimeConfiguration({
        ...runtime,
        PAYABLE_STAGING_SDK_ENABLED: 'false'
    }), /STAGING_INVALID_ADMIN_READ_ONLY_CONFIGURATION/);
});
