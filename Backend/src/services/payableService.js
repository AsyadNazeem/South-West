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
    now = Date.now, timeoutMs = 10000, checkout = false } = {}) {
    const config = readPayableDirectConfig(env, { checkout });
    if (typeof fetchImpl !== 'function') throw new Error('Explicit PAYable transport required');
    const cache = new Map();
    const pending = new Map();
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) {
        throw new Error('Invalid PAYable timeout');
    }

    function requireEnabled() {
        if (!config.enabled || config.environment !== 'sandbox') throw new Error('PAYable gateway disabled');
    }

    function requireRefundWebhook() {
        requireEnabled();
        if (!config.refundWebhookUrl) throw new Error('PAYable refund webhook is not configured');
    }

    function reportHttpFailure(url, response, payload) {
        if (env.APP_ENV !== 'staging' ||
            config.environment !== 'sandbox' ||
            env.PAYABLE_TRANSPORT !== 'direct_api' ||
            env.PAYABLE_STAGING_DIRECT_API_ENABLED !== 'true' ||
            env.PAYABLE_LIVE_ENABLED !== 'false') return;

        const operation =
            url === config.endpoints.directAuth ? 'direct_auth' :
            url === config.endpoints.session ? 'session_creation' :
            null;

        if (!operation) return;

        try {
            const rawType = response.headers?.get('content-type') || '';
            const mime = rawType.split(';')[0].trim().toLowerCase();

            const contentType =
                mime === 'application/json' ||
                mime === 'application/problem+json' ? 'json' :
                mime === 'text/html' ? 'html' :
                mime === 'text/plain' ? 'text' : 'other';

            const httpStatus =
                Number.isInteger(response.status) &&
                response.status >= 100 &&
                response.status <= 599
                    ? response.status : null;

            const diagnostic = {
                event: 'HTTP_ERROR',
                operation,
                httpStatus,
                contentType
            };

            if (operation === 'session_creation' &&
                typeof payload.invoiceId === 'string' &&
                /^[A-Za-z0-9_.:-]{1,100}$/.test(payload.invoiceId)) {
                diagnostic.merchantInvoiceRef = payload.invoiceId;
            }

            console.error(
                'PAYABLE_DIRECT_DIAG ' + JSON.stringify(diagnostic)
            );
        } catch {
            // Diagnostics must not change payment outcomes.
        }
    }

    function reportTransportFailure(url, payload, metadata) {
        try {
            if (env.APP_ENV !== 'staging' ||
                config.environment !== 'sandbox' ||
                env.PAYABLE_TRANSPORT !== 'direct_api' ||
                env.PAYABLE_STAGING_DIRECT_API_ENABLED !== 'true' ||
                env.PAYABLE_LIVE_ENABLED !== 'false') return;

            const operation =
                url === config.endpoints.directAuth ? 'direct_auth' :
                url === config.endpoints.session ? 'session_creation' :
                null;

            if (!operation) return;

            const diagnostic = {
                event: metadata.code,
                operation,
                elapsedMs: metadata.elapsedMs,
                headersReceived: metadata.headersReceived,
                bodyParsed: metadata.bodyParsed,
                httpStatus: metadata.httpStatus
            };

            if (operation === 'session_creation' &&
                typeof payload.invoiceId === 'string' &&
                /^[A-Za-z0-9_.:-]{1,100}$/.test(payload.invoiceId)) {
                diagnostic.merchantInvoiceRef = payload.invoiceId;
            }

            console.error(
                'PAYABLE_DIRECT_DIAG ' + JSON.stringify(diagnostic)
            );
        } catch {
            // Diagnostics must not change payment outcomes.
        }
    }

    async function post(url, authorization, payload) {
        const startedAt = require('node:perf_hooks').performance.now();
        let bodyParsed = false;
        const controller = new AbortController();
        let timer;
        let response;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                reject(providerError('TIMEOUT'));
                controller.abort();
            }, timeoutMs);
        });
        try {
            return await Promise.race([timeout, (async () => {
                response = await fetchImpl(url, {
                    method: 'POST', redirect: 'error', signal: controller.signal,
                    headers: { 'Content-Type': 'application/json', Authorization: authorization },
                    body: JSON.stringify(payload)
                });
                if (response.redirected) throw providerError('INVALID_RESPONSE');
                if (!response.ok) {
                    reportHttpFailure(url, response, payload);
                    await response.body?.cancel();
                    return { httpError: response.status };
                }
                const data = await response.json();
                bodyParsed = true;
                return { data };
            })()]).then(result => {
                if (Object.hasOwn(result, 'httpError')) throw providerError('HTTP_ERROR', result.httpError);
                return result.data;
            });
        } catch (error) {
            const code = controller.signal.aborted ? 'TIMEOUT' :
                response && !response.ok ? 'HTTP_ERROR' :
                response ? 'INVALID_RESPONSE' : 'NETWORK_ERROR';

            if (code !== 'HTTP_ERROR') {
                reportTransportFailure(url, payload, {
                    code,
                    elapsedMs: Math.round(
                        require('node:perf_hooks').performance.now() - startedAt
                    ),
                    headersReceived: Boolean(response),
                    bodyParsed,
                    httpStatus: Number.isInteger(response?.status) &&
                        response.status >= 100 && response.status <= 599
                        ? response.status : null
                });
            }

            if (code === 'HTTP_ERROR') {
                throw providerError(code, response.status);
            }

            throw providerError(code);
        } finally {
            clearTimeout(timer);
        }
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
            (data.environment !== undefined &&
                !(typeof data.environment === 'string' &&
                  [config.environment, config.stage].includes(data.environment.toLowerCase())))) {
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
            logoUrl: config.logoUrl || httpsUrl(input.logoUrl).href, returnUrl: config.returnUrl, cancelUrl: config.cancelUrl,
            originDomain: config.originDomain, webhookUrl: config.webhookUrl
        };
        if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(payload.invoiceId)) throw new Error('Invalid PAYable invoice reference');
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
            if (typeof data.uid !== 'string' || !/^[A-Za-z0-9_.:-]{1,150}$/.test(data.uid) ||
                page.origin !== config.origin || page.pathname.replace(/\/$/, '') !== '/ipg/' + config.stage ||
                [...page.searchParams].length !== 1 || page.searchParams.get('uid') !== data.uid ||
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
