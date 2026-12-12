'use strict';

const { requiresStagingProtection } = require('../config/stagingEnvironment');
const { payableSandboxEnabled } =
    require('../config/payableSandboxGate');

const {
    createGatewayApplicationRouter
} = require('../routes/gatewayApplicationRoutes');

const {
    createGatewayAdminRouter
} = require('../routes/gatewayAdminRoutes');

const {
    createGatewayApplication
} = require('./gatewayApplicationService');

const {
    createGatewayAdmin
} = require('./gatewayAdminService');

function createGatewayRouters({
    env = {},
    models,
    customerAuth,
    authenticate,
    requirePermission,
    testTransport
} = {}) {
    // Customer gateway connections remain restricted to
    // explicitly injected test dependencies.
    // Never use global fetch as a fallback.
    const testEnabled =
        env.NODE_ENV === 'test' &&
        env.PAYABLE_ENABLED === 'true' &&
        env.PAYABLE_APPLICATION_ENABLED === 'true' &&
        env.PAYABLE_ENVIRONMENT === 'sandbox' &&
        typeof testTransport === 'function';

    const sandboxEnabled = payableSandboxEnabled(env);
    const staging = requiresStagingProtection(env);
    const customerEnabled = staging
        ? sandboxEnabled
        : (testEnabled || sandboxEnabled);

    const adminEnabled = !staging &&
        env.PAYABLE_ADMIN_ENABLED === 'true';

    const customer = customerEnabled
        ? createGatewayApplicationRouter({
            stagingAvailability: staging,
            enabled: true,
            customerAuth,
            application: createGatewayApplication({
                models,
                env,
                fetchImpl: testTransport ?? (sandboxEnabled ? globalThis.fetch : undefined)
            })
        })
        : createGatewayApplicationRouter({
            stagingAvailability: staging,
            enabled: false
        });

    const admin = adminEnabled
        ? createGatewayAdminRouter({
            enabled: true,
            authenticate,
            requirePermission,
            service: createGatewayAdmin({ models })
        })
        : createGatewayAdminRouter({
            enabled: false
        });

    return Object.freeze({
        customer,
        admin,
        customerEnabled,
        adminEnabled
    });
}

module.exports = { createGatewayRouters };
