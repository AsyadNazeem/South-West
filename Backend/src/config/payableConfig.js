'use strict';

const { requiresStagingProtection } = require('./stagingEnvironment');

function httpsUrl(value) {
    const url = typeof value === 'string' && URL.canParse(value) && new URL(value);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash ||
        !value.startsWith('https://') || /[\\\s\x00-\x1f]/.test(value)) {
        throw new Error('Invalid PAYable HTTPS URL');
    }
    return url;
}

function readPayableConfig(env = process.env) {
    const staging = requiresStagingProtection(env);

    const stagingSdk = staging &&
        require('./payableStagingSdkGate')
            .payableStagingSdkEnabled(env);

    if ((staging && !stagingSdk) ||
        env.PAYABLE_ENABLED !== 'true') {
        return Object.freeze({ enabled: false });
    }

    const environment = env.PAYABLE_ENVIRONMENT;
    if (!['sandbox', 'live'].includes(environment) ||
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
        endpoints: stagingSdk ? Object.freeze({}) : Object.freeze({
            directAuth: base + '/auth/direct-api', session: base + '/' + stage + '/direct-api',
            refundAuth: base + '/refund/auth', refund: base + '/refund/add'
        }),
        originDomain: originDomain.origin,
        returnUrl: httpsUrl(env.PAYABLE_RETURN_URL).href,
        cancelUrl: env.PAYABLE_CANCEL_URL ? httpsUrl(env.PAYABLE_CANCEL_URL).href : undefined,
        webhookUrl: httpsUrl(env.PAYABLE_WEBHOOK_URL).href,
        refundWebhookUrl: stagingSdk
            ? undefined
            : httpsUrl(env.PAYABLE_REFUND_WEBHOOK_URL).href
    };
    // Keep credentials out of ordinary inspection, object spread and JSON logging.
    for (const [name, suffix] of Object.entries({
        merchantKey: 'MERCHANT_KEY', merchantToken: 'MERCHANT_TOKEN',
        businessKey: 'BUSINESS_KEY', businessToken: 'BUSINESS_TOKEN'
    })) {
        if (stagingSdk &&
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
    return Object.freeze(config);
}

module.exports = { readPayableConfig, httpsUrl };
