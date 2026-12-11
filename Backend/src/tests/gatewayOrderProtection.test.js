'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    operationForOrderStatus,
    evaluateGatewayFinancialState
} = require('../services/gatewayFinancialGuard');

for (const status of [
    'confirmed',
    'processing',
    'partially_shipped',
    'shipped',
    'delivered'
]) {
    test(`${status} requires fulfillment validation`, () => {
        assert.equal(
            operationForOrderStatus(status),
            'fulfill'
        );
    });
}

for (const status of ['cancelled', 'returned']) {
    test(`${status} requires cancellation validation`, () => {
        assert.equal(
            operationForOrderStatus(status),
            'cancel'
        );
    });
}

for (const status of [
    'pending',
    'paid',
    'refunded',
    'unknown',
    null,
    undefined,
    {}
]) {
    test(`unsupported transition ${String(status)} fails closed`, () => {
        assert.throws(
            () => operationForOrderStatus(status),
            /UNSUPPORTED_ORDER_TRANSITION/
        );
    });
}

function unpaidCard() {
    return {
        order: {
            id: '1',
            order_type: 'online',
            total_amount: '100.00',
            payment_status: 'unpaid'
        },
        payments: [{
            id: '2',
            order_id: '1',
            payment_method: 'card',
            amount: '100.00',
            payment_status: 'pending',
            transaction_reference: null
        }],
        attempts: [],
        refunds: []
    };
}

for (const status of [
    'confirmed',
    'processing',
    'partially_shipped',
    'shipped',
    'delivered'
]) {
    test(`unpaid card cannot transition to ${status}`, () => {
        const result = evaluateGatewayFinancialState({
            ...unpaidCard(),
            operation: operationForOrderStatus(status)
        });

        assert.equal(result.allowed, false);
        assert.equal(result.reason, 'PAYMENT_NOT_VERIFIED');
    });
}

for (const status of [
    'confirmed',
    'processing',
    'partially_shipped',
    'shipped',
    'delivered',
    'cancelled',
    'returned'
]) {
    test(`COD retains existing ${status} workflow`, () => {
        const state = unpaidCard();

        state.payments[0].payment_method = 'cash';
        state.payments[0].payment_status = 'unpaid';

        const result = evaluateGatewayFinancialState({
            ...state,
            operation: operationForOrderStatus(status)
        });

        assert.equal(result.allowed, true);
        assert.equal(result.reason, 'NON_GATEWAY_ORDER');
    });
}

const source = fs.readFileSync(
    path.join(
        __dirname,
        '../controllers/orderStatusController.js'
    ),
    'utf8'
);

test('order controller locks order before financial validation', () => {
    const orderLock = source.indexOf(
        'const order = await Order.findByPk'
    );

    const guard = source.indexOf(
        'await financialGuard.inspect'
    );

    assert.ok(orderLock >= 0);
    assert.ok(guard > orderLock);

    assert.match(
        source.slice(orderLock, guard),
        /lock:\s*transaction\.LOCK\.UPDATE/
    );
});

test('existing transition rules run before financial validation', () => {
    const transition = source.indexOf(
        'if (!allowedNextStatuses.includes(nextStatus))'
    );

    const guard = source.indexOf(
        'await financialGuard.inspect'
    );

    assert.ok(transition >= 0);
    assert.ok(guard > transition);
});

test('financial rejection rolls back and returns conflict', () => {
    assert.match(
        source,
        /if \(!financialDecision\.allowed\) \{\s*await transaction\.rollback\(\);\s*transaction = null;\s*return res\.status\(409\)/
    );
});

test('financial guard runs before delivery and order mutations', () => {
    const guard = source.indexOf(
        'await financialGuard.inspect'
    );

    for (const mutation of [
        'Delivery.create(',
        'delivery.save(',
        'fullInvoice.update(',
        'await order.update('
    ]) {
        const position = source.indexOf(mutation);

        assert.ok(position > guard, mutation);
    }
});

test('financial guard receives the active transaction', () => {
    assert.match(
        source,
        /financialGuard\.inspect\(\{\s*order,\s*operation: operationForOrderStatus\(nextStatus\),\s*transaction\s*\}\)/
    );
});
