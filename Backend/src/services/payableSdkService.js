'use strict';

const { createHash } = require('node:crypto');

const SANDBOX_ORIGIN =
    'https://sandboxipgpayment.payable.lk';

function sha512(value) {
    return createHash('sha512')
        .update(value, 'utf8')
        .digest('hex')
        .toUpperCase();
}

function createPayableSdkService({
    env = process.env,
    fetchImpl = globalThis.fetch
} = {}) {

    if (
        env.PAYABLE_SDK_ENABLED !== 'true' ||
        env.PAYABLE_ENVIRONMENT !== 'sandbox'
    ) {
        throw new Error('PAYABLE_SDK_DISABLED');
    }

    const merchantKey = env.PAYABLE_MERCHANT_KEY;
    const merchantToken = env.PAYABLE_MERCHANT_TOKEN;

    if (!merchantKey || !merchantToken) {
        throw new Error('PAYABLE_CREDENTIALS_MISSING');
    }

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
            !/^[A-Za-z0-9-]{1,64}$/.test(invoiceId)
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
            'billingAddressCity'
        ];

        const details = {};

        for (const field of required) {
            const value = input[field];

            if (
                typeof value !== 'string' ||
                !value.trim()
            ) {
                throw new Error(
                    'MISSING_FIELD_' + field
                );
            }

            details[field] = value;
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
            !env.PAYABLE_SANDBOX_CALLBACK_ORIGIN ||
            env.PAYABLE_SANDBOX_CALLBACK_ORIGIN !== returnUrl.origin ||
            webhookUrl.origin !== returnUrl.origin ||
            returnUrl.pathname !== '/payment-result' ||
            returnUrl.search ||
            returnUrl.hash
        ) {
            throw new Error('INVALID_SANDBOX_CALLBACK_ORIGIN');
        }

        const currencyCode = 'LKR';

        const checkValue = sha512([
            merchantKey,
            invoiceId,
            amount,
            currencyCode,
            sha512(merchantToken)
        ].join('|'));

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
            statusReturnUrl:
                SANDBOX_ORIGIN +
                '/ipg/sandbox/status-view',
            integrationType: 'JSDK',
            integrationVersion: '4.1.6'
        };
    }

    async function createSession(input) {

        const payload = buildPayload(input);

        const response = await fetchImpl(
            SANDBOX_ORIGIN + '/ipg/sandbox',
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

        if (!response.ok) {
            throw new Error(
                'PAYABLE_HTTP_' + response.status
            );
        }

        const data = await response.json();

        if (data.status !== 'PENDING' ||
            typeof data.uid !== 'string' || !data.uid.trim() ||
            typeof data.statusIndicator !== 'string' ||
            !data.statusIndicator.trim() ||
            typeof data.paymentPage !== 'string') {
            throw new Error(
                'PAYABLE_SESSION_RESPONSE_INVALID'
            );
        }

        const page = new URL(data.paymentPage);

        if (
            page.origin !== SANDBOX_ORIGIN ||
            !/^\/ipg\/sandbox\/?$/.test(page.pathname) ||
            page.username ||
            page.password ||
            page.hash ||
            page.searchParams.getAll('uid').length !== 1 ||
            page.searchParams.get('uid') !== data.uid
        ) {
            throw new Error(
                'UNTRUSTED_PAYMENT_PAGE'
            );
        }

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
