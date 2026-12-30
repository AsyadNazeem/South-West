'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    checkoutPaymentStatus
} = require('../utils/checkoutPaymentStatus');

test('cash checkout remains unpaid', () => {
    assert.equal(checkoutPaymentStatus('cash'), 'unpaid');
});

test('COD alias remains unpaid', () => {
    assert.equal(checkoutPaymentStatus('cod'), 'unpaid');
});

test('card checkout initializes pending', () => {
    assert.equal(checkoutPaymentStatus('card'), 'pending');
});

test('other payment methods remain unpaid', () => {
    for (const method of [
        'koko', 'mintpay', 'bank_transfer', 'wallet'
    ]) {
        assert.equal(checkoutPaymentStatus(method), 'unpaid');
    }
});

test('client supplied status cannot initialize paid', () => {
    for (const value of [
        'paid', 'confirmed', 'refunded',
        undefined, null, {}, 1
    ]) {
        assert.equal(checkoutPaymentStatus(value), 'unpaid');
    }
});

test('registered checkout uses shared initializer', () => {
    const source = fs.readFileSync(
        path.join(
            __dirname,
            '../controllers/customerCheckoutController.js'
        ),
        'utf8'
    );

    assert.match(
        source,
        /payment_status:\s*checkoutPaymentStatus\(payment_method\)/
    );
});

test('guest checkout uses shared initializer', () => {
    const source = fs.readFileSync(
        path.join(
            __dirname,
            '../controllers/guestCheckoutController.js'
        ),
        'utf8'
    );

    assert.match(
        source,
        /payment_status:\s*checkoutPaymentStatus\(paymentMethod\)/
    );
});

test('checkout initializer never returns paid', () => {
    for (const method of [
        'cash', 'cod', 'card', 'online',
        'koko', 'mintpay', 'other'
    ]) {
        assert.notEqual(
            checkoutPaymentStatus(method),
            'paid'
        );
    }
});
