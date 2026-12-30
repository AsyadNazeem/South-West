'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const { parsePayableWebhook } =
    require('../services/payableWebhookParser');

const { verifyPaymentWebhook } =
    require('../services/payableSignatureService');

const parse = value =>
    parsePayableWebhook(Buffer.from(value));

test('preserves numeric amount and status lexemes', () => {
    const result = parse(
        '{"payableAmount":100.00,"statusCode":1}'
    );

    assert.equal(result.payableAmount, '100.00');
    assert.equal(result.statusCode, '1');
});

test('preserves quoted signed values', () => {
    const result = parse(
        '{"payableAmount":"010.00","statusCode":"01"}'
    );

    assert.equal(result.payableAmount, '010.00');
    assert.equal(result.statusCode, '01');
});

test('does not round large numeric amounts', () => {
    const result = parse(
        '{"payableAmount":9007199254740993.01}'
    );

    assert.equal(
        result.payableAmount,
        '9007199254740993.01'
    );
});

test('preserves escaped JSON strings', () => {
    const result = parse(
        '{"invoiceNo":"invoice\\u002d1"}'
    );

    assert.equal(result.invoiceNo, 'invoice-1');
});

test('rejects duplicate and escaped duplicate keys', () => {
    for (const input of [
        '{"statusCode":1,"statusCode":2}',
        '{"statusCode":1,"status\\u0043ode":2}',
        '{"payableAmount":10,"payableAmount":20}'
    ]) {
        assert.throws(() => parse(input));
    }
});

test('rejects unsafe and unsupported representations', () => {
    for (const input of [
        '[]',
        'null',
        '{"payableAmount":1e2}',
        '{"payableAmount":-10}',
        '{"payableAmount":10.001}',
        '{"statusCode":1.0}',
        '{"statusCode":true}',
        '{"merchantKey":null}',
        '{"invoiceNo":123}',
        '{"__proto__":"invalid"}',
        '{"constructor":"invalid"}',
        '{"metadata":{"nested":true}}',
        '{"statusCode":1,}',
        '{"statusCode":1} trailing'
    ]) {
        assert.throws(() => parse(input), input);
    }
});

test('rejects missing raw body and invalid encoding', () => {
    assert.throws(() => parsePayableWebhook(undefined));
    assert.throws(() => parsePayableWebhook(
        Buffer.from('{}'), 'utf-16'
    ));
    assert.throws(() => parsePayableWebhook(
        Buffer.from([0xff])
    ));
    assert.throws(() => parsePayableWebhook(
        Buffer.alloc(102401)
    ));
});

test('preserves signed numeric webhook representation', () => {
    const merchantKey = 'test-merchant';
    const merchantToken = 'test-token';

    const hash = value => createHash('sha512')
        .update(value).digest('hex').toUpperCase();

    const checkValue = hash([
        merchantKey,
        'order-1',
        'transaction-1',
        '100.00',
        'LKR',
        'invoice-1',
        '1',
        hash(merchantToken)
    ].join('|'));

    const raw = JSON.stringify({
        merchantKey,
        payableOrderId: 'order-1',
        payableTransactionId: 'transaction-1',
        payableCurrency: 'LKR',
        invoiceNo: 'invoice-1',
        checkValue
    }).replace(/}$/, ',"payableAmount":100.00,"statusCode":1}');

    const config = { merchantKey, merchantToken };

    assert.equal(
        verifyPaymentWebhook(parse(raw), config),
        true
    );

    assert.equal(
        verifyPaymentWebhook(
            parse(raw.replace('100.00', '100.0')),
            config
        ),
        false
    );
});
