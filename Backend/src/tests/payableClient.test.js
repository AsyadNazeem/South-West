'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('node:util');
const { readPayableConfig } = require('../config/payableConfig');
const { createPayableService } = require('../services/payableService');
const { paymentSignature, verifyPaymentWebhook, verifyRefundWebhook, amountMinorUnits } =
    require('../services/payableSignatureService');

const origin = 'https://sandboxipgpayment.payable.lk';
const env = {
    PAYABLE_ENABLED: 'true', PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_BASE_URL: origin,
    PAYABLE_CURRENCY: 'LKR', PAYABLE_ORIGIN_DOMAIN: 'https://shop.example',
    PAYABLE_RETURN_URL: 'https://shop.example/return', PAYABLE_CANCEL_URL: 'https://shop.example/cancel',
    PAYABLE_WEBHOOK_URL: 'https://shop.example/payment', PAYABLE_REFUND_WEBHOOK_URL: 'https://shop.example/refund',
    PAYABLE_MERCHANT_KEY: 'merchant', PAYABLE_MERCHANT_TOKEN: 'merchant-secret',
    PAYABLE_BUSINESS_KEY: 'business', PAYABLE_BUSINESS_TOKEN: 'business-secret'
};
const input = {
    invoiceId: 'INV-1', amount: '10', logoUrl: 'https://shop.example/logo.png', orderDescription: 'Order',
    customerFirstName: 'Test', customerLastName: 'User', customerEmail: 'test@example.org',
    customerMobilePhone: '123', billingAddressStreet: 'Street', billingAddressCity: 'City',
    billingAddressCountry: 'LK', billingAddressPostcodeZip: '12345'
};
const auth = { accessToken: 'token', tokenType: 'Bearer', expiresIn: '300', environment: 'sandbox' };
const session = { status: 'PENDING', uid: 'ref', statusIndicator: 'indicator',
    paymentPage: origin + '/ipg/sandbox/?uid=ref' };

function fixture(handler, options = {}) {
    const calls = [];
    const service = createPayableService({ env, ...options, fetchImpl: async (url, init) => {
        calls.push({ url, ...init, body: JSON.parse(init.body) });
        return handler(calls.length, init);
    } });
    return { service, calls };
}

test('configuration is environment-specific and credentials are omitted from inspection', () => {
    const config = readPayableConfig(env);
    assert.equal(config.endpoints.refund, origin + '/ipg/refund/add');
    for (const key of ['MERCHANT_KEY', 'MERCHANT_TOKEN', 'BUSINESS_KEY', 'BUSINESS_TOKEN']) {
        assert.throws(() => readPayableConfig({ ...env, ['PAYABLE_' + key]: '' }), /Invalid/);
        assert.ok(!Object.values({ ...config }).includes(env['PAYABLE_' + key]));
    }
    assert.doesNotMatch(inspect(config) + JSON.stringify(config), /secret/);
    const live = { ...env, PAYABLE_ENVIRONMENT: 'live', PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk' };
    assert.throws(() => readPayableConfig(live));
    assert.equal(readPayableConfig({ ...live, PAYABLE_LIVE_ENABLED: 'true' }).endpoints.session,
        'https://ipgpayment.payable.lk/ipg/pro/direct-api');
    for (const base of [live.PAYABLE_BASE_URL, origin + '.example', origin + '/ipg/other', origin.replace('https:', 'http:')]) {
        assert.throws(() => readPayableConfig({ ...env, PAYABLE_BASE_URL: base }));
    }
    assert.throws(() => readPayableConfig({ ...live, PAYABLE_LIVE_ENABLED: 'true', PAYABLE_BASE_URL: origin }));
});

test('disabled client fails before authentication or session creation', async () => {
    const { service, calls } = fixture(assert.fail, { env: {} });
    await assert.rejects(service.authenticateDirect(), /disabled/);
    await assert.rejects(service.authenticateRefund(), /disabled/);
    await assert.rejects(service.createHostedPaymentSession(input), /disabled/);
    assert.throws(() => service.prepareRefundPayload({}), /disabled/);
    assert.equal(calls.length, 0);
});

test('direct and refund authentication use scoped tokens and refresh before expiry', async () => {
    let clock = 0;
    const { service, calls } = fixture(n => Response.json({ ...auth, accessToken: 'token' + n }), { now: () => clock });
    assert.deepEqual(await Promise.all([service.authenticateDirect(), service.authenticateDirect()]), ['token1', 'token1']);
    assert.equal(await service.authenticateRefund(), 'token2');
    assert.deepEqual(calls.map(c => c.url), [origin + '/ipg/auth/direct-api', origin + '/ipg/refund/auth']);
    assert.deepEqual(calls.map(c => c.body), [{ grant_type: 'client_credentials', originDomain: env.PAYABLE_ORIGIN_DOMAIN },
        { grant_type: 'client_credentials' }]);
    for (const call of calls) {
        assert.equal(call.method, 'POST');
        assert.equal(call.redirect, 'error');
        assert.equal(call.headers.Authorization, Buffer.from('business:business-secret').toString('base64'));
        assert.equal(call.headers['Content-Type'], 'application/json');
    }
    clock = 269999;
    assert.equal(await service.authenticateDirect(), 'token1');
    clock++;
    assert.equal(await service.authenticateDirect(), 'token3');
    clock = 600000;
    assert.equal(await service.authenticateRefund(), 'token4');
});

for (const status of [404, 401]) {
    test('authentication sanitizes HTTP ' + status, async () => {
        const { service, calls } = fixture(() => Response.json({ error: 'Invalid authentication business-secret' }, { status }));
        await assert.rejects(service.authenticateDirect(), error => {
            assert.equal(error.status, status);
            assert.equal(error.code, 'HTTP_ERROR');
            assert.doesNotMatch(inspect(error), /secret|Invalid authentication/);
            return true;
        });
        assert.equal(calls.length, 1);
    });
}

test('Direct authentication accepts uppercase SANDBOX from PAYable', async () => {
    const { service, calls } = fixture(() =>
        Response.json({ ...auth, environment: 'SANDBOX' })
    );

    assert.equal(await service.authenticateDirect(), auth.accessToken);
    assert.equal(calls.length, 1);
});

test('Direct authentication rejects mismatched or malformed environments', async () => {
    for (const environment of [
        'LIVE', 'PRO', 'production', 'unknown',
        ' SANDBOX ', '', null, 123, {}
    ]) {
        const { service, calls } = fixture(() =>
            Response.json({ ...auth, environment })
        );

        await assert.rejects(
            service.authenticateDirect(),
            { code: 'INVALID_RESPONSE' }
        );

        assert.equal(calls.length, 1);
    }
});

test('invalid authentication responses fail closed', async () => {
    for (const response of [new Response('bad JSON'), Response.json(null), Response.json({ ...auth, accessToken: '' }),
        Response.json({ ...auth, expiresIn: 0 }), Response.json({ ...auth, environment: 'live' })]) {
        await assert.rejects(fixture(() => response).service.authenticateRefund(), { code: 'INVALID_RESPONSE' });
    }
});

test('one-time session signs the exact outbound amount and uses trusted callback settings', async () => {
    const { service, calls } = fixture(n => Response.json(n === 1 ? auth : session));
    assert.deepEqual(await service.createHostedPaymentSession({ ...input, paymentType: 2, webhookUrl: 'override' }), session);
    const call = calls[1];
    assert.equal(call.url, origin + '/ipg/sandbox/direct-api');
    assert.equal(call.headers.Authorization, 'Bearer token');
    assert.equal(call.body.amount, '10.00');
    assert.equal(call.body.paymentType, 1);
    assert.equal(call.body.webhookUrl, env.PAYABLE_WEBHOOK_URL);
    assert.equal(call.body.checkValue, paymentSignature(call.body, env.PAYABLE_MERCHANT_TOKEN));
    assert.doesNotMatch(JSON.stringify(call.body), /secret/);
});

test('Direct checkout uses explicit transport and does not require refund configuration', async () => {
    const directEnv = { ...env, PAYABLE_REFUND_WEBHOOK_URL: '' };
    assert.throws(() => createPayableService({ env: directEnv }), /Explicit PAYable transport/);
    const { service, calls } = fixture(n => Response.json(n === 1 ? auth : session), { env: directEnv });
    await assert.rejects(service.authenticateRefund(), /refund webhook/);
    assert.throws(() => service.prepareRefundPayload({}), /refund webhook/);
    assert.equal(calls.length, 0);
    await service.createHostedPaymentSession({ ...input, billingAddressCountry: 'Sri Lanka' });
    assert.equal(calls[1].body.billingAddressCountry, 'LK');
});

test('uncertain session creation outcomes are never retried', async () => {
    const outcomes = [
        () => { throw new Error('business-secret'); },
        () => Response.json({}, { status: 503 }),
        () => Response.json({}),
        (_, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error())))
    ];
    for (const [index, outcome] of outcomes.entries()) {
        const { service, calls } = fixture((n, init) => n === 1 ? Response.json(auth) : outcome(n, init), { timeoutMs: 10 });
        await assert.rejects(service.createHostedPaymentSession(input),
            { code: ['NETWORK_ERROR', 'HTTP_ERROR', 'INVALID_RESPONSE', 'TIMEOUT'][index] });
        assert.equal(calls.length, 2);
    }
});

test('rejects unsafe hosted URLs and mismatched session identifiers', async () => {
    for (const paymentPage of [session.paymentPage.replace('https:', 'http:'), session.paymentPage.replace('sandboxipg', 'ipg'),
        session.paymentPage.replace('.lk', '.lk.example'), session.paymentPage.replace('//', '//user@'),
        session.paymentPage.replace('sandbox/', 'pro/'), session.paymentPage + '&uid=ref',
        session.paymentPage + '&next=fixture', session.paymentPage + 'x']) {
        const { service } = fixture(n => Response.json(n === 1 ? auth : { ...session, paymentPage }));
        await assert.rejects(service.createHostedPaymentSession(input), { code: 'INVALID_RESPONSE' });
    }
});

test('refund preparation compares exact minor units and makes zero requests', () => {
    const { service, calls } = fixture(assert.fail);
    const refund = { orderId: 'oid', originalAmount: '9007199254740993.92', refundAmount: '9007199254740993.91' };
    assert.deepEqual(service.prepareRefundPayload(refund), { orderId: 'oid', refundAmount: refund.refundAmount,
        notifyUrl: env.PAYABLE_REFUND_WEBHOOK_URL });
    assert.throws(() => service.prepareRefundPayload({ ...refund, refundAmount: '9007199254740993.93' }));
    assert.equal(calls.length, 0);
    for (const bad of [0.1, '0.00', '-1', '1e2', '.10', '1.005', '1 ', '', 'Infinity']) {
        assert.throws(() => amountMinorUnits(bad));
    }
});

// Fixed vectors calculated independently, using UTF-8 input and uppercase inner digests.
test('payment creation and payment webhook signatures preserve field representations', () => {
    const config = readPayableConfig(env);
    assert.equal(paymentSignature({ merchantKey: 'merchant', invoiceId: 'INV-1', amount: '10.00', currencyCode: 'LKR' },
        config.merchantToken), '09402985DE63799EC0E230CA2910684707785D35D2189237DDA119DC0A2DB1DD61BE4E006363EC79489FE26DFF3768A8B5DC889278751F41D7607F77ECB3AD06');
    const data = { merchantKey: 'merchant', payableOrderId: 'oid', payableTransactionId: 'tx', payableAmount: '010.0',
        payableCurrency: 'LKR', invoiceNo: 'INV-1', statusCode: '02', checkValue: 'D894F31DFD85D06514A6B08893A2B2D5385DBD77D58511B108375485D4035C39632E95B95F4CD9AEB7C8853928E1B57A17199E3AD1D30C2B50E894EDF5D2ACFC' };
    assert.equal(verifyPaymentWebhook(data, config), true);
    for (const [key, value] of Object.entries({ merchantKey: 'other', payableOrderId: 'other', payableTransactionId: 'other',
        payableAmount: '10.00', payableCurrency: 'USD', invoiceNo: 'INV-2', statusCode: '2', checkValue: 'bad' })) {
        assert.equal(verifyPaymentWebhook({ ...data, [key]: value }, config), false);
    }
    assert.equal(verifyPaymentWebhook({ ...data, payableAmount: 10 }, config), false);
    assert.throws(() => paymentSignature({ merchantKey: 'a|b', invoiceId: 'c', amount: '1', currencyCode: 'LKR' }, 'token'));
});

test('refund webhook validates both signed IDs and rejects conflicting field names', () => {
    const data = { orderId: 'oid', payableRefundTxId: 'refund', checkValue: '3EC2569427E3487CD48BE21986B20856F3551E5530E81D3CC263984319823A930BD034CA6CA8EC1CC220F5C98D6AD03C8F398A21BB93F1B1B131FA81B2EEC696' };
    const verify = fields => verifyRefundWebhook(fields, env.PAYABLE_BUSINESS_TOKEN);
    assert.equal(verify(data), true);
    assert.equal(verify({ ...data, refundTransactionId: 'different' }), false);
    assert.equal(verify({ ...data, orderId: 'different' }), false);
    assert.equal(verify({ ...data, payableRefundTxId: null }), false);
    assert.equal(verify({ ...data, checkValue: data.checkValue.toLowerCase() }), false);
});

test('the live endpoint configuration cannot execute a payment even if the legacy live flag is set', async () => {
    const { service, calls } = fixture(assert.fail, { env: {
        ...env, PAYABLE_ENVIRONMENT: 'live', PAYABLE_BASE_URL: 'https://ipgpayment.payable.lk', PAYABLE_LIVE_ENABLED: 'true'
    } });
    await assert.rejects(service.authenticateDirect(), /disabled/);
    await assert.rejects(service.createHostedPaymentSession(input), /disabled/);
    assert.equal(calls.length, 0);
});

test('Direct API checks merchant invoice references before authentication or dispatch', async () => {
    const { service, calls } = fixture(assert.fail, { checkout: true });
    for (const invoiceId of ['https://example.invalid', 'invoice 100', 'x'.repeat(101)]) {
        await assert.rejects(service.createHostedPaymentSession({ ...input, invoiceId }), /invoice reference/);
    }
    assert.equal(calls.length, 0);
});

test('the auth deadline releases the shared token request when an adapter ignores abort', async () => {
    const { service, calls } = fixture(n => n === 1 ? new Promise(() => {}) : Response.json(auth), { timeoutMs: 20 });
    const results = await Promise.allSettled([service.authenticateDirect(), service.authenticateDirect()]);
    assert.ok(results.every(result => result.status === 'rejected' && result.reason.code === 'TIMEOUT'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(await service.authenticateDirect(), auth.accessToken);
    assert.equal(calls.length, 2);
});

test('a stalled session body times out without another dispatch', async () => {
    const { service, calls } = fixture(n => n === 1 ? Response.json(auth) : {
        ok: true, json: () => new Promise(() => {})
    }, { timeoutMs: 20 });
    await assert.rejects(service.createHostedPaymentSession(input), { code: 'TIMEOUT' });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].signal.aborted, true);
});

test('hosted identifiers rejected by the browser are rejected before the attempt enters awaiting payment', async () => {
    for (const uid of ['name with spaces', 'x'.repeat(151), 'uid/segment', 'a+b']) {
        const paymentPage = origin + '/ipg/sandbox/?uid=' + encodeURIComponent(uid);
        const { service } = fixture(n => Response.json(n === 1 ? auth : { ...session, paymentPage, uid }));
        await assert.rejects(service.createHostedPaymentSession(input), { code: 'INVALID_RESPONSE' });
    }
});


test('Incomplete staging diagnostic configuration remains disabled', async () => {
    const diagnosticEnv = {
        ...env,
        APP_ENV: 'staging',
        PAYABLE_TRANSPORT: 'direct_api',
        PAYABLE_STAGING_DIRECT_API_ENABLED: 'true',
        PAYABLE_LIVE_ENABLED: 'false'
    };

    // Synthetic configuration cannot satisfy actual staging guards.
    const { requiresStagingProtection } =
        require('../config/stagingEnvironment');

    assert.equal(requiresStagingProtection(diagnosticEnv), true);

    const { service, calls } = fixture(assert.fail, {
        env: diagnosticEnv,
        checkout: true
    });

    await assert.rejects(
        service.createHostedPaymentSession(input),
        /disabled/
    );

    assert.equal(calls.length, 0);
});

test('Direct HTTP failures outside staging remain sanitized and are never retried', async () => {
    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        const { service, calls } = fixture(n =>
            n === 1
                ? Response.json(auth)
                : new Response(
                    'merchant-secret business-secret test@example.org',
                    {
                        status: 422,
                        headers: {
                            'content-type': 'text/html'
                        }
                    }
                )
        );

        await assert.rejects(
            service.createHostedPaymentSession(input),
            error => {
                assert.equal(error.code, 'HTTP_ERROR');
                assert.equal(error.status, 422);
                assert.doesNotMatch(
                    inspect(error),
                    /merchant-secret|business-secret|test@example.org/
                );
                return true;
            }
        );

        assert.equal(calls.length, 2);
        assert.equal(messages.length, 0);
    } finally {
        console.error = originalError;
    }
});


const directDiagnosticEnv = {
    ...env,
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',

    PAYABLE_TRANSPORT: 'direct_api',
    PAYABLE_ENABLED: 'true',
    PAYABLE_APPLICATION_ENABLED: 'true',
    PAYABLE_SDK_ENABLED: 'false',
    PAYABLE_STAGING_SDK_ENABLED: 'false',
    PAYABLE_STAGING_DIRECT_API_ENABLED: 'true',
    PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true',
    PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'false',
    PAYABLE_TEST_ACTUAL_SETTLEMENT: 'false',
    PAYABLE_LIVE_ENABLED: 'false',
    PAYABLE_ADMIN_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true',
    LOCAL_CARD_PREVIEW: 'false',

    CUSTOMER_APP_URL: 'https://staging.southwest.lk',
    PUBLIC_API_URL: 'https://api-staging.southwest.lk',

    PAYABLE_ORIGIN_DOMAIN: 'https://staging.southwest.lk',
    PAYABLE_SANDBOX_CALLBACK_ORIGIN: 'https://staging.southwest.lk',
    PAYABLE_RETURN_URL: 'https://staging.southwest.lk/payment-result',
    PAYABLE_WEBHOOK_URL: 'https://api-staging.southwest.lk/api/gateway/webhooks/payment',
    PAYABLE_LOGO_URL: 'https://staging.southwest.lk/SWLogo.png',
    PAYABLE_CANCEL_URL: '',
    PAYABLE_REFUND_WEBHOOK_URL: ''
};

test('Staging Direct authentication logs only approved HTTP metadata', async () => {
    const { payableStagingDirectApiEnabled } =
        require('../config/payableStagingSdkGate');

    assert.equal(
        payableStagingDirectApiEnabled(directDiagnosticEnv),
        true
    );

    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        const { service, calls } = fixture(() =>
            Response.json({
                error: 'business-secret merchant-secret test@example.org'
            }, { status: 401 }),
            {
                env: directDiagnosticEnv,
                checkout: true
            }
        );

        await assert.rejects(
            service.authenticateDirect(),
            { code: 'HTTP_ERROR', status: 401 }
        );

        assert.equal(calls.length, 1);
        assert.deepEqual(messages, [
            'PAYABLE_DIRECT_DIAG ' + JSON.stringify({
                event: 'HTTP_ERROR',
                operation: 'direct_auth',
                httpStatus: 401,
                contentType: 'json'
            })
        ]);
    } finally {
        console.error = originalError;
    }
});

test('Staging Direct session rejection logs correlation without sensitive data', async () => {
    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        const { service, calls } = fixture(n =>
            n === 1
                ? Response.json(auth)
                : new Response(
                    'merchant-secret business-secret test@example.org',
                    {
                        status: 422,
                        headers: {
                            'content-type': 'text/html; charset=utf-8'
                        }
                    }
                ),
            {
                env: directDiagnosticEnv,
                checkout: true
            }
        );

        await assert.rejects(
            service.createHostedPaymentSession(input),
            { code: 'HTTP_ERROR', status: 422 }
        );

        assert.equal(calls.length, 2);

        assert.deepEqual(messages, [
            'PAYABLE_DIRECT_DIAG ' + JSON.stringify({
                event: 'HTTP_ERROR',
                operation: 'session_creation',
                httpStatus: 422,
                contentType: 'html',
                merchantInvoiceRef: input.invoiceId
            })
        ]);
    } finally {
        console.error = originalError;
    }
});

test('Staging Direct diagnostic logger failure preserves original HTTP outcome', async () => {
    const originalError = console.error;

    console.error = () => {
        throw new Error('Synthetic logger failure');
    };

    try {
        const { service, calls } = fixture(n =>
            n === 1
                ? Response.json(auth)
                : Response.json({}, { status: 503 }),
            {
                env: directDiagnosticEnv,
                checkout: true
            }
        );

        await assert.rejects(
            service.createHostedPaymentSession(input),
            { code: 'HTTP_ERROR', status: 503 }
        );

        assert.equal(calls.length, 2);
    } finally {
        console.error = originalError;
    }
});


test('Staging Direct transport failure diagnostics distinguish failure stages', async () => {
    const scenarios = [
        {
            name: 'authentication timeout',
            operation: 'direct_auth',
            code: 'TIMEOUT',
            headersReceived: false,
            httpStatus: null,
            requests: 1,
            handler: () => new Promise(() => {})
        },
        {
            name: 'session timeout before headers',
            operation: 'session_creation',
            code: 'TIMEOUT',
            headersReceived: false,
            httpStatus: null,
            requests: 2,
            handler: n => n === 1
                ? Response.json(auth)
                : new Promise(() => {})
        },
        {
            name: 'session timeout after headers',
            operation: 'session_creation',
            code: 'TIMEOUT',
            headersReceived: true,
            httpStatus: 200,
            requests: 2,
            handler: n => n === 1
                ? Response.json(auth)
                : {
                    ok: true,
                    status: 200,
                    json: () => new Promise(() => {})
                }
        },
        {
            name: 'session network failure',
            operation: 'session_creation',
            code: 'NETWORK_ERROR',
            headersReceived: false,
            httpStatus: null,
            requests: 2,
            handler: n => {
                if (n === 1) return Response.json(auth);
                throw new Error(
                    'merchant-secret business-secret test@example.org'
                );
            }
        },
        {
            name: 'session invalid JSON',
            operation: 'session_creation',
            code: 'INVALID_RESPONSE',
            headersReceived: true,
            httpStatus: 200,
            requests: 2,
            handler: n => n === 1
                ? Response.json(auth)
                : new Response(
                    'merchant-secret business-secret test@example.org',
                    { status: 200 }
                )
        }
    ];

    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        for (const scenario of scenarios) {
            messages.length = 0;

            const { service, calls } = fixture(
                scenario.handler,
                {
                    env: directDiagnosticEnv,
                    checkout: true,
                    timeoutMs: 100
                }
            );

            await assert.rejects(
                service.createHostedPaymentSession(input),
                { code: scenario.code },
                scenario.name
            );

            assert.equal(
                calls.length,
                scenario.requests,
                scenario.name
            );

            assert.equal(messages.length, 1);

            const prefix = 'PAYABLE_DIRECT_DIAG ';

            assert.ok(messages[0].startsWith(prefix));

            const diagnostic = JSON.parse(
                messages[0].slice(prefix.length)
            );

            assert.ok(Number.isInteger(diagnostic.elapsedMs));
            assert.ok(diagnostic.elapsedMs >= 0);

            const { elapsedMs, ...metadata } = diagnostic;

            assert.deepEqual(metadata, {
                event: scenario.code,
                operation: scenario.operation,
                headersReceived: scenario.headersReceived,
                bodyParsed: false,
                httpStatus: scenario.httpStatus,
                ...(scenario.operation === 'session_creation'
                    ? { merchantInvoiceRef: input.invoiceId }
                    : {})
            });

            assert.doesNotMatch(
                messages[0],
                /merchant-secret|business-secret|test@example.org/
            );
        }
    } finally {
        console.error = originalError;
    }
});

test('Extended transport diagnostics remain disabled outside staging', async () => {
    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        const { service, calls } = fixture(
            () => new Promise(() => {}),
            { timeoutMs: 20 }
        );

        await assert.rejects(
            service.authenticateDirect(),
            { code: 'TIMEOUT' }
        );

        assert.equal(calls.length, 1);
        assert.equal(messages.length, 0);
    } finally {
        console.error = originalError;
    }
});

test('Extended diagnostic logger failure preserves timeout outcome', async () => {
    const originalError = console.error;

    console.error = () => {
        throw new Error('Synthetic logger failure');
    };

    try {
        const { service, calls } = fixture(
            () => new Promise(() => {}),
            {
                env: directDiagnosticEnv,
                checkout: true,
                timeoutMs: 20
            }
        );

        await assert.rejects(
            service.authenticateDirect(),
            { code: 'TIMEOUT' }
        );

        assert.equal(calls.length, 1);
    } finally {
        console.error = originalError;
    }
});


test('Validation inspection preserves HTTP rejection and redacts provider data', async () => {
    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        const { service, calls } = fixture(n =>
            n === 1
                ? Response.json(auth)
                : Response.json({
                    errors: {
                        invoiceId: ['Invalid invoiceId'],
                        billingAddressCountry: ['Invalid country']
                    },
                    message: 'merchant-secret business-secret test@example.org',
                    accessToken: 'PRIVATE-TOKEN-123',
                    arbitraryPrivateKey: 'PRIVATE-VALUE-456'
                }, { status: 400 }),
            {
                env: directDiagnosticEnv,
                checkout: true
            }
        );

        await assert.rejects(
            service.createHostedPaymentSession(input),
            { code: 'HTTP_ERROR', status: 400 }
        );

        assert.equal(calls.length, 2);
        assert.equal(messages.length, 2);

        const prefix = 'PAYABLE_DIRECT_DIAG ';

        const details = JSON.parse(
            messages[1].slice(prefix.length)
        );

        assert.deepEqual(details, {
            event: 'HTTP_VALIDATION_DETAILS',
            operation: 'session_creation',
            httpStatus: 400,
            inspection: 'parsed',
            mentionedFields: [
                'billingAddressCountry',
                'invoiceId'
            ],
            recognizedKeys: ['errors', 'message'],
            merchantInvoiceRef: input.invoiceId
        });

        assert.doesNotMatch(
            messages.join('\n'),
            /merchant-secret|business-secret|test@example.org|PRIVATE-TOKEN|PRIVATE-VALUE|arbitraryPrivateKey/
        );
    } finally {
        console.error = originalError;
    }
});

test('Validation inspection safely handles malformed and oversized JSON', async () => {
    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        for (const body of [
            '{"message":"PRIVATE-MALFORMED',
            JSON.stringify({ message: 'PRIVATE'.repeat(2000) })
        ]) {
            messages.length = 0;

            const { service, calls } = fixture(n =>
                n === 1
                    ? Response.json(auth)
                    : new Response(body, {
                        status: 400,
                        headers: {
                            'content-type': 'application/json'
                        }
                    }),
                {
                    env: directDiagnosticEnv,
                    checkout: true
                }
            );

            await assert.rejects(
                service.createHostedPaymentSession(input),
                { code: 'HTTP_ERROR', status: 400 }
            );

            assert.equal(calls.length, 2);
            assert.equal(messages.length, 2);
            assert.match(messages[1], /"inspection":"unavailable"/);
            assert.doesNotMatch(messages.join('\n'), /PRIVATE/);
        }
    } finally {
        console.error = originalError;
    }
});

test('Validation inspection preserves HTTP rejection with stalled body', async () => {
    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        const { service, calls } = fixture(n =>
            n === 1
                ? Response.json(auth)
                : new Response(new ReadableStream({
                    pull() {
                        return new Promise(() => {});
                    }
                }), {
                    status: 400,
                    headers: {
                        'content-type': 'application/json'
                    }
                }),
            {
                env: directDiagnosticEnv,
                checkout: true,
                timeoutMs: 150
            }
        );

        await assert.rejects(
            service.createHostedPaymentSession(input),
            { code: 'HTTP_ERROR', status: 400 }
        );

        assert.equal(calls.length, 2);
        assert.equal(messages.length, 2);
        assert.match(messages[1], /"inspection":"unavailable"/);
    } finally {
        console.error = originalError;
    }
});

test('Validation inspection remains disabled outside staging', async () => {
    const messages = [];
    const originalError = console.error;

    console.error = (...args) => messages.push(args.join(' '));

    try {
        const { service, calls } = fixture(n =>
            n === 1
                ? Response.json(auth)
                : Response.json({
                    errors: { invoiceId: ['Invalid'] }
                }, { status: 400 })
        );

        await assert.rejects(
            service.createHostedPaymentSession(input),
            { code: 'HTTP_ERROR', status: 400 }
        );

        assert.equal(calls.length, 2);
        assert.equal(messages.length, 0);
    } finally {
        console.error = originalError;
    }
});

test('Validation inspection logger failure preserves HTTP rejection', async () => {
    const originalError = console.error;

    console.error = () => {
        throw new Error('Synthetic logger failure');
    };

    try {
        const { service, calls } = fixture(n =>
            n === 1
                ? Response.json(auth)
                : Response.json({
                    errors: { invoiceId: ['Invalid'] }
                }, { status: 422 }),
            {
                env: directDiagnosticEnv,
                checkout: true
            }
        );

        await assert.rejects(
            service.createHostedPaymentSession(input),
            { code: 'HTTP_ERROR', status: 422 }
        );

        assert.equal(calls.length, 2);
    } finally {
        console.error = originalError;
    }
});
