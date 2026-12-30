'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const backend = require('../config/paymentAvailability');

const expected = {
    cash: true,
    card: false,
    koko: false,
    mintpay: false
};

test('backend payment configuration matches operational methods', () => {
    assert.deepEqual(
        backend.PAYMENT_AVAILABILITY,
        expected
    );
});

test('cash and COD aliases remain enabled', async () => {

    for (const method of ['cash', 'cod']) {
        assert.equal(
            backend.isPaymentMethodEnabled(method),
            true
        );

    }
});

test('unavailable providers are rejected by both configurations', async () => {

    for (const method of ['card', 'koko', 'mintpay']) {
        assert.equal(
            backend.isPaymentMethodEnabled(method),
            false
        );

    }
});

test('unknown and invalid payment methods are rejected', async () => {

    for (const method of [
        'bank_transfer',
        'unknown',
        '',
        null,
        undefined,
        123,
        'constructor',
        '__proto__',
        'toString'
    ]) {
        assert.equal(
            backend.isPaymentMethodEnabled(method),
            false
        );

    }
});

test('payment availability configurations are immutable', async () => {

    assert.equal(
        Object.isFrozen(backend.PAYMENT_AVAILABILITY),
        true
    );


});
