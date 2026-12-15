'use strict';

const { readPayableDirectConfig, httpsUrl } = require('../config/payableConfig');
const { amountMinorUnits, paymentSignature, signedField } = require('./payableSignatureService');

function providerError(code, status) {
    return Object.assign(new Error('PAYable ' + code), { code, status });
}

function decimalAmount(value) {
    const minor = amountMinorUnits(value);
    return String(minor / 100n) + '.' + String(minor % 100n).padStart(2, '0');
}

function createPayableService({ env = process.env, fetchImpl,
    now = Date.now, timeoutMs = 10000 } = {}) {
    const config = readPayableDirectConfig(env);
    if (typeof fetchImpl !== 'function') throw new Error('Explicit PAYable transport required');
    const cache = new Map();
    const pending = new Map();
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) {
        throw new Error('Invalid PAYable timeout');
    }

    function requireEnabled() {
        if (!config.enabled) throw new Error('PAYable gateway disabled');
    }

    function requireRefundWebhook() {
        requireEnabled();
        if (!config.refundWebhookUrl) throw new Error('PAYable refund webhook is not configured');
    }

    async function post(url, authorization, payload) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let response;
        try {
            response = await fetchImpl(url, {
                method: 'POST', redirect: 'error', signal: controller.signal,
                headers: { 'Content-Type': 'application/json', Authorization: authorization },
                body: JSON.stringify(payload)
            });
            if (response.redirected) throw providerError('INVALID_RESPONSE');
            if (!response.ok) {
                await response.body?.cancel();
            } else {
                return await response.json();
            }
        } catch (error) {
            if (controller.signal.aborted) throw providerError('TIMEOUT');
            throw providerError(response ? 'INVALID_RESPONSE' : 'NETWORK_ERROR');
        } finally {
            clearTimeout(timer);
        }
        throw providerError('HTTP_ERROR', response.status);
    }

    async function authenticate(kind) {
        const body = { grant_type: 'client_credentials' };
        if (kind === 'directAuth') body.originDomain = config.originDomain;
        const authorization = Buffer.from(config.businessKey + ':' + config.businessToken).toString('base64');
        const start = now();
        const data = await post(config.endpoints[kind], authorization, body);
        const ttl = data?.expiresIn;
        if (data?.tokenType !== 'Bearer' || typeof data.accessToken !== 'string' ||
            !/^[A-Za-z0-9._~+/-]+=*$/.test(data.accessToken) ||
            !['number', 'string'].includes(typeof ttl) || !/^\d+$/.test(String(ttl)) ||
            !Number.isSafeInteger(Number(ttl)) || Number(ttl) <= 0 ||
            (data.environment !== undefined && ![config.environment, config.stage].includes(data.environment))) {
            throw providerError('INVALID_RESPONSE');
        }
        const expires = start + Math.min(Number(ttl), 300) * 1000;
        if (now() >= expires) throw providerError('EXPIRED_TOKEN');
        cache.set(kind, { token: data.accessToken, reuseUntil: expires - 30000 });
        return data.accessToken;
    }

    async function token(kind) {
        requireEnabled();
        const cached = cache.get(kind);
        if (cached && now() < cached.reuseUntil) return cached.token;
        if (!pending.has(kind)) {
            pending.set(kind, authenticate(kind).finally(() => pending.delete(kind)));
        }
        return pending.get(kind);
    }

    async function createHostedPaymentSession(input) {
        requireEnabled();
        const payload = {
            merchantKey: config.merchantKey, invoiceId: signedField(input.invoiceId),
            paymentType: 1, amount: decimalAmount(input.amount), currencyCode: config.currency,
            logoUrl: httpsUrl(input.logoUrl).href, returnUrl: config.returnUrl, cancelUrl: config.cancelUrl,
            originDomain: config.originDomain, webhookUrl: config.webhookUrl
        };
        for (const key of ['orderDescription', 'customerFirstName', 'customerLastName', 'customerMobilePhone',
            'customerEmail', 'billingAddressStreet', 'billingAddressCity', 'billingAddressCountry',
            'billingAddressPostcodeZip']) {
            if (typeof input[key] !== 'string' || !input[key].trim()) throw new Error('Missing PAYable ' + key);
            payload[key] = input[key];
        }
        if (['lk', 'lka', 'sri lanka'].includes(payload.billingAddressCountry.trim().toLowerCase())) {
            payload.billingAddressCountry = 'LK';
        }
        payload.checkValue = paymentSignature(payload, config.merchantToken);
        const accessToken = await token('directAuth');
        // Exactly one POST. A timeout, bad response or disconnect can follow a successful creation.
        const data = await post(config.endpoints.session, 'Bearer ' + accessToken, payload);
        try {
            const page = httpsUrl(data.paymentPage);
            if (page.origin !== config.origin || page.pathname.replace(/\/$/, '') !== '/ipg/' + config.stage ||
                [...page.searchParams].length !== 1 || page.searchParams.get('uid') !== signedField(data.uid) ||
                data.status !== 'PENDING') throw new Error();
            return { paymentPage: page.href, uid: data.uid, statusIndicator: signedField(data.statusIndicator),
                status: data.status };
        } catch {
            throw providerError('INVALID_RESPONSE');
        }
    }

    function prepareRefundPayload({ orderId, refundAmount, originalAmount }) {
        requireRefundWebhook();
        if (amountMinorUnits(refundAmount) > amountMinorUnits(originalAmount)) {
            throw new Error('PAYable refund exceeds original amount');
        }
        return { orderId: signedField(orderId), refundAmount: decimalAmount(refundAmount),
            notifyUrl: config.refundWebhookUrl };
    }

    return Object.freeze({
        authenticateDirect: () => token('directAuth'), authenticateRefund: async () => {
            requireRefundWebhook();
            return token('refundAuth');
        },
        createHostedPaymentSession, prepareRefundPayload
    });
}

module.exports = { createPayableService };
