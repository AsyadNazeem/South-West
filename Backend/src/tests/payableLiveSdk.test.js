'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { liveEnv, liveSdkEnv } = require('./fixtures/payableLiveFixture');
const { readGatewayPaymentConfig, readPayableSdkConfig, readPayableDirectConfig } = require('../config/payableConfig');
const { payableLiveCheckoutEnabled, payableLiveSettlementEnabled, payableLiveOutboxEnabled } = require('../config/payableLiveGate');
const { isPaymentMethodEnabled } = require('../config/paymentAvailability');
const { createPayableSdkService } = require('../services/payableSdkService');

const base = 'https://ipgpayment.payable.lk/ipg/pro';
const input = {
    logoUrl: 'https://southwest.lk/SWLogo.png',
    orderDescription: 'Fixture order',
    customerFirstName: 'Fixture',
    customerLastName: 'Customer',
    customerMobilePhone: '0771234567',
    customerEmail: 'fixture@example.invalid',
    billingAddressStreet: 'Fixture Street',
    billingAddressCity: 'Galle',
    billingAddressCountry: 'LK',
    billingAddressPostcodeZip: '80000',
    amount: '10.00',
    invoiceId: 'SW123456789012345678'
};
const session = {
    status: 'PENDING', uid: 'session-ref', statusIndicator: 'indicator',
    paymentPage: base + '/?uid=session-ref'
};

test('explicit Standard live JSDK requires only merchant credentials and production configuration', () => {
    const env = liveSdkEnv();
    const config = readGatewayPaymentConfig(env);
    assert.equal(config.environment, 'live');
    assert.equal(config.stage, 'pro');
    assert.equal(config.businessKey, undefined);
    assert.equal(config.businessToken, undefined);
    assert.deepEqual(config.endpoints, {});
    assert.ok(!JSON.stringify(config).includes(env.PAYABLE_MERCHANT_TOKEN));
    assert.equal(payableLiveSettlementEnabled(env), true);
    assert.equal(payableLiveOutboxEnabled(env), true);
    assert.equal(payableLiveCheckoutEnabled(env), true);
    assert.equal(isPaymentMethodEnabled('card', env), true);
    assert.throws(() => readPayableDirectConfig(env, { checkout: true }));
    assert.equal(payableLiveSettlementEnabled(liveEnv({ PAYABLE_LIVE_JSDK_ENABLED: 'true' })), false);
});

test('JSDK live flags, environment, credentials and callbacks fail closed', () => {
    for (const changes of [
        { PAYABLE_LIVE_JSDK_ENABLED: undefined },
        { PAYABLE_LIVE_JSDK_ENABLED: 'false' },
        { PAYABLE_SDK_ENABLED: undefined },
        { PAYABLE_SDK_ENABLED: 'false' },
        { PAYABLE_ENVIRONMENT: 'sandbox' },
        { PAYABLE_LIVE_ENABLED: 'false' },
        { PAYABLE_LIVE_SETTLEMENT_ENABLED: 'false' },
        { PAYABLE_APPLICATION_ENABLED: 'false' },
        { APP_ENV: 'staging' },
        { NODE_ENV: 'development' },
        { DB_NAME: 'southwes_staging' },
        { DB_USER: 'wrong' },
        { PAYABLE_BASE_URL: 'https://sandboxipgpayment.payable.lk' },
        { PAYABLE_ORIGIN_DOMAIN: 'https://staging.southwest.lk' },
        { PAYABLE_RETURN_URL: 'https://southwest.lk/elsewhere' },
        { PAYABLE_WEBHOOK_URL: 'https://api-staging.southwest.lk/api/gateway/webhooks/payment' },
        { PAYABLE_LOGO_URL: 'https://southwest.lk/SWLogo.png?unsafe=1' },
        { PAYABLE_MERCHANT_TOKEN: undefined },
        { PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true' },
        { SANDBOX_DISABLE_EMAILS: 'true' },
        { GATEWAY_DISPOSABLE_TEST_RUNNER: 'true' }
    ]) {
        const env = liveSdkEnv(changes);
        assert.equal(payableLiveSettlementEnabled(env), false, JSON.stringify(changes));
        assert.equal(payableLiveCheckoutEnabled(env), false, JSON.stringify(changes));
        assert.throws(() => createPayableSdkService({ env, fetchImpl: assert.fail }));
    }
});

test('live JSDK checkout can be disabled independently of signed callbacks and outbox', () => {
    const env = liveSdkEnv({ PAYABLE_LIVE_CHECKOUT_ENABLED: 'false' });
    assert.equal(payableLiveSettlementEnabled(env), true);
    assert.equal(payableLiveOutboxEnabled(env), true);
    assert.equal(isPaymentMethodEnabled('card', env), false);
    assert.throws(() => createPayableSdkService({ env, fetchImpl: assert.fail }), /PAYABLE_SDK_DISABLED/);
});

test('live SDK sends the JSDK 4.1.6 signed contract without Business auth', async () => {
    const env = liveSdkEnv();
    let calls = 0;
    const client = createPayableSdkService({ env, fetchImpl: async (url, init) => {
        calls++;
        assert.equal(url, base);
        assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'error');
        assert.equal(init.headers['Content-Type'], 'application/json');
        assert.equal(init.headers.Authorization, undefined);
        const body = JSON.parse(init.body);
        const hash = s => createHash('sha512').update(s).digest('hex').toUpperCase();
        assert.equal(body.checkValue, hash([
            env.PAYABLE_MERCHANT_KEY, input.invoiceId, input.amount, 'LKR', hash(env.PAYABLE_MERCHANT_TOKEN)
        ].join('|')));
        assert.equal(body.merchantKey, env.PAYABLE_MERCHANT_KEY);
        assert.equal(body.invoiceId, input.invoiceId);
        assert.equal(body.amount, input.amount);
        assert.equal(body.currencyCode, 'LKR');
        assert.equal(body.billingAddressCountry, 'LKA');
        assert.equal(body.statusReturnUrl, base + '/status-view');
        assert.equal(body.returnUrl, env.PAYABLE_RETURN_URL);
        assert.equal(body.webhookUrl, env.PAYABLE_WEBHOOK_URL);
        assert.equal(body.refererUrl, 'https://southwest.lk/');
        assert.equal(body.integrationType, 'JSDK');
        assert.equal(body.integrationVersion, '4.1.6');
        assert.equal(body.paymentType, '1');
        assert.ok(!init.body.includes(env.PAYABLE_MERCHANT_TOKEN));
        assert.equal(body.businessKey, undefined);
        assert.equal(body.businessToken, undefined);
        return Response.json(session);
    } });
    assert.deepEqual(await client.createSession(input), {
        paymentPage: session.paymentPage, uid: session.uid, statusIndicator: session.statusIndicator
    });
    assert.equal(calls, 1);
});

test('live JSDK refuses unexpected hosted URLs and response contracts', async () => {
    for (const changes of [
        { paymentPage: 'https://sandboxipgpayment.payable.lk/ipg/sandbox/?uid=session-ref' },
        { paymentPage: 'https://ipgpayment.payable.lk.evil.invalid/ipg/pro/?uid=session-ref' },
        { paymentPage: base + '/direct-api?uid=session-ref' },
        { paymentPage: base + '/?uid=session-ref&uid=other' },
        { paymentPage: base + '/?uid=other' },
        { paymentPage: base + '/?uid=session-ref#fragment' },
        { status: 'SUCCESS' },
        { uid: undefined },
        { statusIndicator: undefined }
    ]) {
        const client = createPayableSdkService({
            env: liveSdkEnv(), fetchImpl: async () => Response.json({ ...session, ...changes })
        });
        await assert.rejects(client.createSession(input), /UNTRUSTED_PAYMENT_PAGE|PAYABLE_SESSION_RESPONSE_INVALID/);
    }
    const client = createPayableSdkService({ env: liveSdkEnv(), fetchImpl: assert.fail });
    await assert.rejects(client.createSession({ ...input, logoUrl: 'https://southwest.lk/other.png' }), /INVALID_MERCHANT_ORIGIN/);
});

test('sandbox SDK continues using only its own host and cannot activate production', async () => {
    const origin = 'https://sandboxipgpayment.payable.lk';
    const env = {
        ...liveSdkEnv(),
        NODE_ENV: 'development', APP_ENV: 'development',
        DB_NAME: 'south_west', DB_USER: 'local',
        PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_LIVE_ENABLED: 'false',
        PAYABLE_LIVE_JSDK_ENABLED: 'false',
        PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true', SANDBOX_DISABLE_EMAILS: 'true',
        PAYABLE_BASE_URL: origin,
        PAYABLE_ORIGIN_DOMAIN: 'https://local.example.invalid',
        PAYABLE_SANDBOX_CALLBACK_ORIGIN: 'https://local.example.invalid',
        PAYABLE_RETURN_URL: 'https://local.example.invalid/payment-result',
        PAYABLE_WEBHOOK_URL: 'https://local.example.invalid/api/gateway/webhooks/payment',
        PAYABLE_LOGO_URL: 'https://local.example.invalid/logo.png'
    };
    assert.equal(readPayableSdkConfig(env).environment, 'sandbox');
    assert.equal(payableLiveCheckoutEnabled(env), false);
    const client = createPayableSdkService({ env, fetchImpl: async (url, init) => {
        assert.equal(url, origin + '/ipg/sandbox');
        assert.equal(JSON.parse(init.body).statusReturnUrl, origin + '/ipg/sandbox/status-view');
        return Response.json({ ...session, paymentPage: origin + '/ipg/sandbox/?uid=session-ref' });
    } });
    await client.createSession({ ...input, logoUrl: env.PAYABLE_LOGO_URL });
});

test('published JSDK callback signature works with the merchant token alone', () => {
    const env = liveSdkEnv();
    const config = readGatewayPaymentConfig(env);
    const { verifyPaymentWebhook } = require('../services/payableSignatureService');
    const data = {
        merchantKey: env.PAYABLE_MERCHANT_KEY,
        payableOrderId: 'provider-order',
        payableTransactionId: 'provider-transaction',
        payableAmount: '10.00',
        payableCurrency: 'LKR',
        invoiceNo: input.invoiceId,
        statusCode: '1'
    };
    const hash = s => createHash('sha512').update(s).digest('hex').toUpperCase();
    data.checkValue = hash([
        data.merchantKey, data.payableOrderId, data.payableTransactionId,
        data.payableAmount, data.payableCurrency, data.invoiceNo,
        data.statusCode, hash(env.PAYABLE_MERCHANT_TOKEN)
    ].join('|'));
    assert.equal(verifyPaymentWebhook(data, config), true);
    assert.equal(verifyPaymentWebhook({ ...data, payableAmount: '1.00' }, config), false);
    assert.equal(verifyPaymentWebhook({ ...data, invoiceNo: 'different' }, config), false);
    assert.equal(verifyPaymentWebhook({ ...data, statusCode: '2' }, config), false);
});


test('live JSDK diagnostics redact sensitive values', async t => {
    const configuration = liveSdkEnv();
    const entries = [];

    t.mock.method(console, 'warn', (...args) => {
        entries.push(args);
    });

    const privateValue = 'PRIVATE_PROVIDER_VALUE_123';

    const scenarios = [
        {
            fetchImpl: async () => {
                throw new Error(privateValue);
            },
            expected: 'TRANSPORT_FAILED'
        },
        {
            fetchImpl: async () =>
                new Response(privateValue, { status: 422 }),
            expected: 'HTTP_REJECTED'
        },
        {
            fetchImpl: async () =>
                new Response(privateValue),
            expected: 'INVALID_JSON'
        },
        {
            fetchImpl: async () => Response.json({
                status: privateValue,
                uid: privateValue,
                statusIndicator: privateValue,
                paymentPage: privateValue
            }),
            expected: 'RESPONSE_CONTRACT_REJECTED'
        },
        {
            fetchImpl: async () => Response.json({
                ...session,
                paymentPage: base + '/?uid=' + privateValue
            }),
            expected: 'HOSTED_URL_REJECTED'
        }
    ];

    for (const scenario of scenarios) {
        const client = createPayableSdkService({
            env: configuration,
            fetchImpl: scenario.fetchImpl
        });

        await assert.rejects(client.createSession(input));

        const entry = entries.at(-1);

        assert.equal(entry[0], '[PAYABLE_JSDK_DIAG]');
        assert.equal(JSON.parse(entry[1]).event, scenario.expected);
    }

    const output = JSON.stringify(entries);

    for (const secret of [
        privateValue,
        configuration.PAYABLE_MERCHANT_KEY,
        configuration.PAYABLE_MERCHANT_TOKEN,
        input.customerEmail,
        input.customerMobilePhone,
        session.statusIndicator,
        session.uid
    ]) {
        assert.ok(!output.includes(secret), 'Sensitive value leaked');
    }
});
