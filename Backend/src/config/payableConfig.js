'use strict';

const { payableTransport } = require('./payableTransport');
const { requiresStagingProtection } = require('./stagingEnvironment');

function httpsUrl(value) {
    const url = typeof value === 'string' && URL.canParse(value) && new URL(value);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash ||
        !value.startsWith('https://') || /[\\\s\x00-\x1f]/.test(value)) {
        throw new Error('Invalid PAYable HTTPS URL');
    }
    return url;
}

function readConfig(env, sdkOnly, requireRefundWebhook = false, checkout = false) {
    const staging = requiresStagingProtection(env);
    if (env.PAYABLE_ENABLED !== 'true' ||
        (staging && !(sdkOnly ? require('./payableStagingSdkGate').payableStagingSdkEnabled(env)
            : checkout && require('./payableStagingSdkGate').payableStagingDirectApiEnabled(env)))) {
        return Object.freeze({ enabled: false });
    }

    const environment = env.PAYABLE_ENVIRONMENT;
    const liveSdk = sdkOnly && environment === 'live' &&
        require('./payableLiveGate').payableLiveSdkConfigured(env);
    if ((sdkOnly && (payableTransport(env) !== 'jsdk' ||
        (environment === 'sandbox' ? env.PAYABLE_LIVE_ENABLED !== 'false' : !liveSdk))) ||
        !['sandbox', 'live'].includes(environment) ||
        (environment === 'live' && env.PAYABLE_LIVE_ENABLED !== 'true')) {
        throw new Error('Invalid or disabled PAYable environment');
    }
    const sandbox = environment === 'sandbox';
    const origin = sandbox ? 'https://sandboxipgpayment.payable.lk' : 'https://ipgpayment.payable.lk';
    const base = origin + '/ipg';
    if (![origin, origin + '/', base, base + '/'].includes(env.PAYABLE_BASE_URL)) {
        throw new Error('Invalid PAYable base URL for environment');
    }
    if (env.PAYABLE_CURRENCY !== 'LKR') throw new Error('Invalid PAYable currency');
    const originDomain = httpsUrl(env.PAYABLE_ORIGIN_DOMAIN);
    if (originDomain.href !== originDomain.origin + '/') throw new Error('Invalid PAYable origin domain');
    const stage = sandbox ? 'sandbox' : 'pro';
    const config = {
        enabled: true, environment, origin, stage, currency: 'LKR',
        endpoints: sdkOnly ? Object.freeze({}) : Object.freeze({
            directAuth: base + '/auth/direct-api', session: base + '/' + stage + '/direct-api',
            refundAuth: base + '/refund/auth', refund: base + '/refund/add'
        }),
        originDomain: originDomain.origin,
        returnUrl: httpsUrl(env.PAYABLE_RETURN_URL).href,
        cancelUrl: env.PAYABLE_CANCEL_URL ? httpsUrl(env.PAYABLE_CANCEL_URL).href : undefined,
        webhookUrl: httpsUrl(env.PAYABLE_WEBHOOK_URL).href,
        ...(!sdkOnly && !checkout && (requireRefundWebhook || env.PAYABLE_REFUND_WEBHOOK_URL)
            ? { refundWebhookUrl: httpsUrl(env.PAYABLE_REFUND_WEBHOOK_URL).href } : {})
    };
    // Keep credentials out of ordinary inspection, object spread and JSON logging.
    for (const [name, suffix] of Object.entries({
        merchantKey: 'MERCHANT_KEY', merchantToken: 'MERCHANT_TOKEN',
        businessKey: 'BUSINESS_KEY', businessToken: 'BUSINESS_TOKEN'
    })) {
        if (sdkOnly &&
            ['businessKey', 'businessToken'].includes(name)) {
            continue;
        }

        const value = env['PAYABLE_' + suffix];
        if (typeof value !== 'string' || !value || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value) ||
            (name === 'businessKey' && value.includes(':')) || (name === 'merchantKey' && value.includes('|'))) {
            throw new Error('Invalid PAYABLE_' + suffix);
        }
        Object.defineProperty(config, name, { value });
    }
    if (!sandbox && env.NODE_ENV === 'production') {
        const logo = httpsUrl(env.PAYABLE_LOGO_URL);

        if (staging ||
            (sdkOnly ? !liveSdk : payableTransport(env) !== 'direct_api') ||
            config.originDomain !== 'https://southwest.lk' ||
            config.returnUrl !== 'https://southwest.lk/payment-result' ||
            config.webhookUrl !== 'https://api.southwest.lk/api/gateway/webhooks/payment' ||
            (config.cancelUrl && config.cancelUrl !== config.returnUrl) ||
            logo.origin !== config.originDomain ||
            /[?#]/.test(env.PAYABLE_LOGO_URL)) {
            throw new Error('Invalid PAYable live callback configuration');
        }

        config.logoUrl = logo.href;
    }

    if ((sdkOnly && sandbox) || (checkout && staging)) {
        const logo = httpsUrl(env.PAYABLE_LOGO_URL);
        const reservedLocalHosts = [
            'southwest.lk', 'www.southwest.lk', 'api.southwest.lk', 'admin.southwest.lk',
            'staging.southwest.lk', 'api-staging.southwest.lk', 'admin-staging.southwest.lk'
        ];
        const callbackOrigin = config.originDomain;
        const webhookOrigin = staging
            ? require('./stagingEnvironment').STAGING_RUNTIME.apiOrigin
            : callbackOrigin;
        if ((!staging && reservedLocalHosts.includes(originDomain.hostname)) ||
            env.PAYABLE_SANDBOX_CALLBACK_ORIGIN !== callbackOrigin ||
            config.returnUrl !== callbackOrigin + '/payment-result' ||
            config.webhookUrl !== webhookOrigin + '/api/gateway/webhooks/payment' ||
            (config.cancelUrl && config.cancelUrl !== config.returnUrl) ||
            logo.origin !== callbackOrigin || /[?#]/.test(env.PAYABLE_LOGO_URL)) {
            throw new Error(sdkOnly ? 'Invalid PAYable SDK callback configuration' : 'Invalid PAYable Direct API callback configuration');
        }
        config.logoUrl = logo.href;
    }

    return Object.freeze(config);
}

function readPayableConfig(env = process.env) {
    return readConfig(env, false, true);
}

function readPayableDirectConfig(env = process.env, { checkout = false } = {}) {
    return readConfig(env, false, false, checkout);
}

function readPayableSdkConfig(env = process.env) {
    return readConfig(env, true);
}

function readGatewayPaymentConfig(env = process.env) {
    const transport = payableTransport(env);
    if (transport === 'direct_api') return readPayableDirectConfig(env, { checkout: true });
    if (transport !== 'jsdk') return Object.freeze({ enabled: false });
    if (env.PAYABLE_ENVIRONMENT === 'live') {
        return require('./payableLiveGate').payableLiveSdkConfigured(env)
            ? readPayableSdkConfig(env) : Object.freeze({ enabled: false });
    }
    if (!require('./payableSandboxGate').payableSandboxEnabled(env)) {
        return Object.freeze({ enabled: false });
    }
    return readPayableSdkConfig(env);
}

module.exports = { readPayableConfig, readPayableDirectConfig, readPayableSdkConfig, readGatewayPaymentConfig, httpsUrl };
