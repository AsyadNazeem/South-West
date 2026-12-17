'use strict';

const { paymentSignature } = require('./payableSignatureService');
const { payableTransport } = require('../config/payableTransport');
const { readPayableSdkConfig } = require('../config/payableConfig');

const { payableLiveCheckoutEnabled } = require('../config/payableLiveGate');

function createPayableSdkService({
    env = process.env,
    fetchImpl
} = {}) {

    if (
        typeof fetchImpl !== 'function' ||
        payableTransport(env) !== 'jsdk' ||
        !['sandbox', 'live'].includes(env.PAYABLE_ENVIRONMENT) ||
        (env.PAYABLE_ENVIRONMENT === 'live' && !payableLiveCheckoutEnabled(env))
    ) {
        throw new Error('PAYABLE_SDK_DISABLED');
    }

    const { requiresStagingProtection, STAGING_RUNTIME } =
        require('../config/stagingEnvironment');

    const staging = requiresStagingProtection(env);

    if (staging &&
        !require('../config/payableStagingSdkGate')
            .payableStagingSdkEnabled(env)) {
        throw new Error('PAYABLE_SDK_DISABLED');
    }

    const config = readPayableSdkConfig(env);
    if (!config.enabled) throw new Error('PAYABLE_SDK_DISABLED');
    const { merchantKey, merchantToken } = config;
    const live = config.environment === 'live';
    const sessionPath = '/ipg/' + config.stage;
    const sessionUrl = config.origin + sessionPath;

    function buildPayload(input) {

        const amount = input.amount;
        const invoiceId = input.invoiceId;

        if (
            typeof amount !== 'string' ||
            !/^\d{1,13}\.\d{2}$/.test(amount) ||
            BigInt(amount.replace('.', '')) <= 0n
        ) {
            throw new Error('INVALID_PAYMENT_AMOUNT');
        }

        if (
            typeof invoiceId !== 'string' ||
            !/^[A-Za-z0-9-]{1,20}$/.test(invoiceId)
        ) {
            throw new Error('INVALID_INVOICE_ID');
        }

        const required = [
            'logoUrl',
            'orderDescription',
            'customerFirstName',
            'customerLastName',
            'customerMobilePhone',
            'customerEmail',
            'billingAddressStreet',
            'billingAddressCity',
            'billingAddressCountry',
            'billingAddressPostcodeZip'
        ];

        const details = {};

        for (const field of required) {
            const value = input[field];

            if (
                typeof value !== 'string' ||
                !value.trim() || /[\x00-\x1f\x7f]/.test(value)
            ) {
                throw new Error(
                    'MISSING_FIELD_' + field
                );
            }

            details[field] = value;
        }

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.customerEmail) ||
            !/^[+0-9() -]+$/.test(details.customerMobilePhone) || !/\d/.test(details.customerMobilePhone) ||
            !['lk','lka','sri lanka'].includes(details.billingAddressCountry.trim().toLowerCase())) {
            throw new Error('INVALID_BILLING_DETAILS');
        }
        const origin = new URL(
            env.PAYABLE_ORIGIN_DOMAIN
        );

        const returnUrl = new URL(
            env.PAYABLE_RETURN_URL
        );

        const webhookUrl = new URL(
            env.PAYABLE_WEBHOOK_URL
        );

        const logo = new URL(details.logoUrl);

        for (const url of [
            origin, returnUrl, webhookUrl, logo
        ]) {
            if (
                url.protocol !== 'https:' ||
                url.username ||
                url.password ||
                url.hash
            ) {
                throw new Error('INVALID_CALLBACK_URL');
            }
        }

        if (
            returnUrl.origin !== origin.origin ||
            logo.search || origin.search || ((staging || live) && details.logoUrl !== env.PAYABLE_LOGO_URL) ||
            logo.origin !== origin.origin
        ) {
            throw new Error('INVALID_MERCHANT_ORIGIN');
        }

        if (
            webhookUrl.pathname !==
            '/api/gateway/webhooks/payment'
        ) {
            throw new Error('INVALID_WEBHOOK_ROUTE');
        }

        if (
            (!live && env.PAYABLE_SANDBOX_CALLBACK_ORIGIN !== returnUrl.origin) ||
            webhookUrl.origin !== (
                live ? 'https://api.southwest.lk'
                    : staging ? STAGING_RUNTIME.apiOrigin : returnUrl.origin
            ) ||
            webhookUrl.search ||
            returnUrl.pathname !== '/payment-result' ||
            returnUrl.search ||
            returnUrl.hash
        ) {
            throw new Error(live ? 'INVALID_LIVE_CALLBACK_ORIGIN' : 'INVALID_SANDBOX_CALLBACK_ORIGIN');
        }

        const currencyCode = 'LKR';

        const checkValue = paymentSignature({ merchantKey, invoiceId, amount, currencyCode }, merchantToken);

        return {
            ...details,
            merchantKey,
            invoiceId,
            amount,
            currencyCode,
            checkValue,
            paymentType: '1',
            billingAddressCountry: 'LKA',
            billingAddressPostcodeZip:
                input.billingAddressPostcodeZip || '0000',
            isSameShippingAddress: '1',
            returnUrl: returnUrl.href,
            webhookUrl: webhookUrl.href,
            refererUrl: origin.href,
            statusReturnUrl: sessionUrl + '/status-view',
            integrationType: 'JSDK',
            integrationVersion: '4.1.6'
        };
    }

    async function createSession(input) {

        const payload = buildPayload(input);

        function diagnostic(event, details = {}) {
            if (!live) return;

            try {
                console.warn('[PAYABLE_JSDK_DIAG]', JSON.stringify({
                    event,
                    invoiceRef: /^SW[0-9a-f]{18}$/.test(input.invoiceId)
                        ? input.invoiceId : 'redacted',
                    ...details
                }));
            } catch {
                // Diagnostics must not affect payment processing.
            }
        }

        let response;
        try {
            response = await fetchImpl(
                sessionUrl,
                {
                    method: 'POST',
                    redirect: 'error',
                    headers: {
                        'Content-Type': 'application/json',
                        Accept: 'application/json'
                    },
                    body: JSON.stringify(payload),
                    signal: AbortSignal.timeout(15000)
                }
            );
        } catch {
            diagnostic('TRANSPORT_FAILED');
            throw new Error('PAYABLE_TRANSPORT_FAILED');
        }
        if (!response || response.redirected) {
            diagnostic('INVALID_HTTP_RESPONSE');
            throw new Error('PAYABLE_SESSION_RESPONSE_INVALID');
        }
        if (!response.ok) {
            diagnostic('HTTP_REJECTED', {
                httpStatus: Number.isInteger(response.status)
                    && response.status >= 100
                    && response.status <= 599
                    ? response.status : null
            });
            if (live) {
                let reader;
                let timer;

                try {
                    const rawType = (
                        response.headers?.get('content-type') || ''
                    ).toLowerCase();

                    const contentType = rawType.includes('json')
                        ? 'json'
                        : rawType.includes('html')
                            ? 'html'
                            : rawType.includes('text/plain')
                                ? 'text' : 'other';

                    const fields = [
                        'merchantKey', 'invoiceId', 'amount',
                        'currencyCode', 'checkValue', 'paymentType',
                        'logoUrl', 'orderDescription',
                        'customerFirstName', 'customerLastName',
                        'customerMobilePhone', 'customerEmail',
                        'billingAddressStreet', 'billingAddressCity',
                        'billingAddressCountry',
                        'billingAddressPostcodeZip',
                        'isSameShippingAddress', 'returnUrl',
                        'webhookUrl', 'refererUrl', 'statusReturnUrl',
                        'integrationType', 'integrationVersion'
                    ];

                    const allowedKeys = [
                        'status', 'statusCode', 'code', 'error',
                        'errors', 'message', 'field', 'fields',
                        'details', 'validation', 'reason', 'title'
                    ];

                    const mentionedFields = new Set();
                    const recognizedKeys = new Set();

                    let inspection = 'unavailable';

                    if (response.body?.getReader) {
                        reader = response.body.getReader();

                        const timeout = new Promise((_, reject) => {
                            timer = setTimeout(
                                () => reject(new Error('DIAG_TIMEOUT')),
                                500
                            );
                        });

                        const chunks = [];
                        let size = 0;

                        while (true) {
                            const result = await Promise.race([
                                reader.read(), timeout
                            ]);

                            if (result.done) {
                                inspection = 'complete';
                                break;
                            }

                            size += result.value.byteLength;

                            if (size > 8192) {
                                inspection = 'size_limit';
                                break;
                            }

                            chunks.push(Buffer.from(result.value));
                        }

                        if (inspection === 'complete') {
                            try {
                                const parsed = JSON.parse(
                                    Buffer.concat(chunks).toString('utf8')
                                );

                                inspection = 'parsed';

                                function inspect(value, depth = 0) {
                                    if (depth > 8) return;

                                    if (typeof value === 'string') {
                                        const lower = value.toLowerCase();

                                        for (const field of fields) {
                                            if (lower.includes(
                                                field.toLowerCase()
                                            )) {
                                                mentionedFields.add(field);
                                            }
                                        }
                                        return;
                                    }

                                    if (!value ||
                                        typeof value !== 'object') return;

                                    for (const [key, child] of
                                        Object.entries(value)) {
                                        if (allowedKeys.includes(key)) {
                                            recognizedKeys.add(key);
                                        }

                                        if (fields.includes(key)) {
                                            mentionedFields.add(key);
                                        }

                                        inspect(child, depth + 1);
                                    }
                                }

                                inspect(parsed);

                            } catch {
                                inspection = 'non_json';
                            }
                        }
                    }

                    diagnostic('HTTP_VALIDATION_DETAILS', {
                        contentType,
                        inspection,
                        mentionedFields: [...mentionedFields].sort(),
                        recognizedKeys: [...recognizedKeys].sort()
                    });

                } catch {
                    diagnostic('HTTP_VALIDATION_DETAILS', {
                        inspection: 'unavailable'
                    });

                } finally {
                    clearTimeout(timer);

                    if (reader) {
                        try {
                            Promise.resolve(reader.cancel())
                                .catch(() => {});
                            reader.releaseLock();
                        } catch {
                            // Best effort cleanup.
                        }
                    }
                }
            }

            throw new Error(
                'PAYABLE_HTTP_' + response.status
            );
        }

        let data;
        try {
            data = await response.json();
        } catch {
            diagnostic('INVALID_JSON');
            throw new Error('PAYABLE_SESSION_RESPONSE_INVALID');
        }

        if (!data || data.status !== 'PENDING' ||
            typeof data.uid !== 'string' || !/^[A-Za-z0-9_.:-]{1,150}$/.test(data.uid) ||
            typeof data.statusIndicator !== 'string' ||
            !data.statusIndicator.trim() ||
            typeof data.paymentPage !== 'string') {
            diagnostic('RESPONSE_CONTRACT_REJECTED', {
                providerStatus: [
                    'PENDING', 'SUCCESS', 'FAILED', 'ERROR',
                    'DECLINED', 'CANCELLED', 'INVALID_AMOUNT',
                    'INVALID_AUTHENTICATION', 'INVALID_REQUEST'
                ].includes(data?.status) ? data.status : 'OTHER',
                validUid: typeof data?.uid === 'string'
                    && /^[A-Za-z0-9_.:-]{1,150}$/.test(data.uid),
                hasStatusIndicator: typeof data?.statusIndicator === 'string'
                    && Boolean(data.statusIndicator.trim()),
                hasPaymentPage: typeof data?.paymentPage === 'string'
            });

            throw new Error(
                'PAYABLE_SESSION_RESPONSE_INVALID'
            );
        }

        if (!URL.canParse(data.paymentPage)) {
            diagnostic('HOSTED_URL_INVALID');
            throw new Error('UNTRUSTED_PAYMENT_PAGE');
        }
        const page = new URL(data.paymentPage);

        if (
            page.origin !== config.origin ||
            ![sessionPath, sessionPath + '/'].includes(page.pathname) ||
            page.username ||
            page.password ||
            page.hash ||
            [...page.searchParams].length !== 1 ||
            page.searchParams.get('uid') !== data.uid
        ) {
            diagnostic('HOSTED_URL_REJECTED', {
                originMatches: page.origin === config.origin,
                pathMatches: [sessionPath, sessionPath + '/'].includes(page.pathname),
                queryCount: [...page.searchParams].length,
                uidMatches: page.searchParams.get('uid') === data.uid,
                hasCredentials: Boolean(page.username || page.password),
                hasFragment: Boolean(page.hash)
            });

            throw new Error(
                'UNTRUSTED_PAYMENT_PAGE'
            );
        }

        diagnostic('SESSION_ACCEPTED');

        return {
            paymentPage: page.href,
            uid: data.uid,
            statusIndicator: data.statusIndicator
        };
    }

    return Object.freeze({
        buildPayload,
        createSession
    });
}

module.exports = {
    createPayableSdkService
};
