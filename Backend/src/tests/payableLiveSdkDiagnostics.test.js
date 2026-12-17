'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    liveSdkEnv
} = require('./fixtures/payableLiveFixture');

const {
    createPayableSdkService
} = require('../services/payableSdkService');

const input = {
    logoUrl: 'https://southwest.lk/SWLogo.png',
    orderDescription: 'Diagnostic fixture order',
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

async function inspectRejection(responseFactory) {
    const logs = [];
    const originalWarn = console.warn;
    const env = liveSdkEnv();

    let calls = 0;

    console.warn = (...args) => {
        logs.push(args.join(' '));
    };

    try {
        const client = createPayableSdkService({
            env,
            fetchImpl: async () => {
                calls++;
                return responseFactory();
            }
        });

        await assert.rejects(
            client.createSession(input),
            /PAYABLE_HTTP_400/
        );

        assert.equal(calls, 1);

        const events = logs
            .filter(line =>
                line.startsWith('[PAYABLE_JSDK_DIAG] ')
            )
            .map(line => JSON.parse(
                line.slice('[PAYABLE_JSDK_DIAG] '.length)
            ));

        assert.ok(events.some(
            event => event.event === 'HTTP_REJECTED'
                && event.httpStatus === 400
        ));

        const details = events.find(
            event => event.event === 'HTTP_VALIDATION_DETAILS'
        );

        assert.ok(details, 'Missing validation diagnostic');

        const serialized = JSON.stringify(events);

        for (const secret of [
            env.PAYABLE_MERCHANT_TOKEN,
            env.PAYABLE_MERCHANT_KEY,
            input.customerEmail,
            input.customerMobilePhone,
            input.billingAddressStreet,
            'PRIVATE_PROVIDER_MESSAGE_987654',
            'PRIVATE_SIGNATURE_987654'
        ]) {
            if (secret) {
                assert.ok(
                    !serialized.includes(secret),
                    'Sensitive fixture data appeared in logs'
                );
            }
        }

        return details;

    } finally {
        console.warn = originalWarn;
    }
}

test('live JSDK identifies recognized validation fields', async () => {
    const details = await inspectRejection(() =>
        Response.json({
            errors: {
                customerMobilePhone: [
                    'Invalid customerMobilePhone'
                ],
                billingAddressCountry: [
                    'Invalid billingAddressCountry'
                ]
            }
        }, { status: 400 })
    );

    assert.equal(details.contentType, 'json');
    assert.equal(details.inspection, 'parsed');

    assert.ok(
        details.mentionedFields.includes('customerMobilePhone')
    );

    assert.ok(
        details.mentionedFields.includes('billingAddressCountry')
    );

    assert.ok(details.recognizedKeys.includes('errors'));
});

test('live JSDK excludes sensitive provider response values', async () => {
    const env = liveSdkEnv();

    const details = await inspectRejection(() =>
        Response.json({
            merchantKey: env.PAYABLE_MERCHANT_KEY,
            merchantToken: env.PAYABLE_MERCHANT_TOKEN,
            customerEmail: input.customerEmail,
            customerMobilePhone: input.customerMobilePhone,
            billingAddressStreet: input.billingAddressStreet,
            checkValue: 'PRIVATE_SIGNATURE_987654',
            message: 'PRIVATE_PROVIDER_MESSAGE_987654'
        }, { status: 400 })
    );

    assert.equal(details.inspection, 'parsed');
});

test('live JSDK handles malformed JSON safely', async () => {
    const details = await inspectRejection(() =>
        new Response('{"error": invalid JSON', {
            status: 400,
            headers: {
                'Content-Type': 'application/json'
            }
        })
    );

    assert.equal(details.inspection, 'non_json');
});

test('live JSDK handles HTML rejection safely', async () => {
    const details = await inspectRejection(() =>
        new Response('<html>Rejected</html>', {
            status: 400,
            headers: {
                'Content-Type': 'text/html'
            }
        })
    );

    assert.equal(details.contentType, 'html');
    assert.equal(details.inspection, 'non_json');
});

test('live JSDK limits oversized response inspection', async () => {
    const details = await inspectRejection(() =>
        Response.json({
            message: 'x'.repeat(20000)
        }, { status: 400 })
    );

    assert.equal(details.inspection, 'size_limit');
});

test('live JSDK preserves rejection when body stalls', async () => {
    const start = Date.now();

    const details = await inspectRejection(() =>
        new Response(
            new ReadableStream({
                start() {
                    // Intentionally never supplies a body.
                }
            }),
            {
                status: 400,
                headers: {
                    'Content-Type': 'application/json'
                }
            }
        )
    );

    assert.equal(details.inspection, 'unavailable');

    assert.ok(
        Date.now() - start < 3000,
        'Diagnostic inspection exceeded safe test duration'
    );
});

test('live JSDK preserves rejection when logger fails', async () => {
    const originalWarn = console.warn;
    let calls = 0;

    console.warn = () => {
        throw new Error('MOCK_LOGGER_FAILURE');
    };

    try {
        const client = createPayableSdkService({
            env: liveSdkEnv(),
            fetchImpl: async () => {
                calls++;

                return Response.json({
                    error: 'Invalid amount'
                }, { status: 400 });
            }
        });

        await assert.rejects(
            client.createSession(input),
            /PAYABLE_HTTP_400/
        );

        assert.equal(calls, 1);

    } finally {
        console.warn = originalWarn;
    }
});
