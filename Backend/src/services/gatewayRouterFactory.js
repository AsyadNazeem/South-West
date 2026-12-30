'use strict';

const { payableLiveCheckoutEnabled, payableLiveSettlementEnabled } =
    require('../config/payableLiveGate');

const { requiresStagingProtection } = require('../config/stagingEnvironment');
const { isPaymentMethodEnabled } = require('../config/paymentAvailability');
const { payableStagingAdminReadOnlyEnabled } =
    require('../config/payableStagingAdminGate');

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
    testTransport,
    verifySyntheticReplacement,
    verifyTerminalFailure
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

    const liveEnabled = payableLiveCheckoutEnabled(env);
    const liveProcessing = payableLiveSettlementEnabled(env);
    const sandboxEnabled = !liveEnabled &&
        isPaymentMethodEnabled('card', env);
    const staging = requiresStagingProtection(env);
    const localAvailability = env.NODE_ENV === 'development' &&
        (sandboxEnabled || (env.APP_ENV === 'development' && env.DB_NAME === 'south_west' &&
            ['127.0.0.1', 'localhost'].includes(env.DB_HOST) && Number(env.DB_PORT || 3306) === 3306));
    const exposeAvailability =
        staging || localAvailability || liveProcessing;
    const customerEnabled = staging
        ? sandboxEnabled
        : (testEnabled || sandboxEnabled || liveProcessing);

    const production = env.NODE_ENV === 'production' && !staging;
    const terminalRecoveryEnabled = !production && typeof verifyTerminalFailure === 'function' &&
        require('../config/payableSandboxSettlementGate').payableSandboxSettlementEnabled(env);
    const adminEnabled = !staging &&
        env.PAYABLE_ADMIN_ENABLED === 'true' &&
        (!production || require('../config/payableLiveDatabaseIdentity').productionDatabaseConfigured(env));

    const stagingAdminReadOnly = staging &&
        payableStagingAdminReadOnlyEnabled(env);

    const customer = customerEnabled
        ? createGatewayApplicationRouter({
            stagingAvailability: exposeAvailability,
            enabled: true,
            checkoutEnabled: liveProcessing ? liveEnabled : true,
            customerAuth,
            application: createGatewayApplication({
                models,
                env,
                fetchImpl: !staging && testEnabled ? testTransport : globalThis.fetch,
                verifySyntheticReplacement: !staging && testEnabled ? verifySyntheticReplacement : undefined
            })
        })
        : createGatewayApplicationRouter({
            stagingAvailability: exposeAvailability,
            enabled: false
        });

    const admin = (adminEnabled || stagingAdminReadOnly ||
        (staging && terminalRecoveryEnabled))
        ? createGatewayAdminRouter({
            enabled: true,
            authenticate,
            requirePermission,
            terminalRecoveryEnabled,
            terminalRecoveryOnly: staging,
            stagingReadOnly: stagingAdminReadOnly,
            liveOperationsOnly: production,
            service: createGatewayAdmin({ models, env, verifyTerminalFailure })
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
