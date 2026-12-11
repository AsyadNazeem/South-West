'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    evaluateGatewayFinancialState
} = require('../services/gatewayFinancialGuard');

const controller = fs.readFileSync(
    path.join(__dirname, '../controllers/deliveryController.js'),
    'utf8'
);

const update = controller.split(
    'exports.updateDelivery ='
)[1].split('exports.deleteDelivery =')[0];

const deletion = controller.split(
    'exports.deleteDelivery ='
)[1];

function fixture() {
    return {
        order: {
            id: 1,
            order_type: 'online',
            total_amount: '100.00',
            payment_status: 'unpaid'
        },
        payments: [{
            id: 2,
            order_id: 1,
            payment_method: 'card',
            payment_status: 'pending',
            amount: '100.00'
        }],
        attempts: [],
        refunds: [],
        operation: 'fulfill'
    };
}

function confirmed() {
    const data = fixture();

    data.order.payment_status = 'paid';
    data.payments[0].payment_status = 'paid';
    data.payments[0].transaction_reference = 'tx-1';

    data.attempts = [{
        id: 3,
        order_id: 1,
        payment_id: 2,
        provider: 'payable',
        environment: 'sandbox',
        currency: 'LKR',
        expected_amount: '100.00',
        status: 'confirmed',
        provider_order_id: 'provider-order-1',
        provider_transaction_id: 'tx-1'
    }];

    return data;
}

test('uninitiated card cannot progress delivery', () => {
    assert.equal(
        evaluateGatewayFinancialState(fixture()).allowed,
        false
    );
});

test('verified card can progress delivery', () => {
    assert.equal(
        evaluateGatewayFinancialState(confirmed()).allowed,
        true
    );
});

for (const status of [
    'created',
    'session_requested',
    'awaiting_payment',
    'unknown',
    'failed',
    'cancelled',
    'expired'
]) {
    test(`card delivery blocked for attempt ${status}`, () => {
        const data = confirmed();
        data.attempts[0].status = status;

        assert.equal(
            evaluateGatewayFinancialState(data).allowed,
            false
        );
    });
}

test('paid card with pending refund cannot progress', () => {
    const data = confirmed();

    data.refunds.push({
        id: 4,
        attempt_id: 3,
        provider: 'payable',
        environment: 'sandbox',
        amount: '20.00',
        status: 'pending'
    });

    assert.equal(
        evaluateGatewayFinancialState(data).allowed,
        false
    );
});

test('paid card cannot be cancelled without refund', () => {
    const data = confirmed();
    data.operation = 'cancel';

    assert.equal(
        evaluateGatewayFinancialState(data).allowed,
        false
    );
});

test('fully refunded card can be cancelled', () => {
    const data = confirmed();

    data.operation = 'cancel';
    data.order.payment_status = 'refunded';
    data.payments[0].payment_status = 'refunded';

    data.refunds.push({
        id: 4,
        attempt_id: 3,
        provider: 'payable',
        environment: 'sandbox',
        amount: '100.00',
        status: 'completed',
        provider_refund_transaction_id: 'refund-tx-1'
    });

    assert.equal(
        evaluateGatewayFinancialState(data).allowed,
        true
    );
});

test('card delivery deletion denied before initiation', () => {
    const data = fixture();
    data.operation = 'delete';

    assert.equal(
        evaluateGatewayFinancialState(data).allowed,
        false
    );
});

test('confirmed card delivery deletion denied', () => {
    const data = confirmed();
    data.operation = 'delete';

    assert.equal(
        evaluateGatewayFinancialState(data).allowed,
        false
    );
});

for (const operation of ['fulfill', 'cancel', 'delete']) {
    test(`existing COD operation preserved: ${operation}`, () => {
        const data = fixture();

        data.operation = operation;
        data.payments[0].payment_method = 'cash';
        data.payments[0].payment_status = 'unpaid';

        assert.equal(
            evaluateGatewayFinancialState(data).allowed,
            true
        );
    });
}

for (const [name, source] of [
    ['update', update],
    ['delete', deletion]
]) {
    test(`${name} acquires order lock before delivery lock`, () => {
        const orderLock = source.indexOf(
            'const lockedOrder ='
        );

        const deliveryLock = source.indexOf(
            'const delivery = lockedOrder'
        );

        assert.ok(orderLock >= 0);
        assert.ok(deliveryLock > orderLock);
    });

    test(`${name} revalidates delivery association`, () => {
        assert.ok(
            source.includes('DELIVERY_ASSOCIATION_CHANGED')
        );
    });

    test(`${name} includes transactional financial guard`, () => {
        assert.match(
            source,
            /financialGuard\.inspect\(\{[\s\S]*?order: lockedOrder,[\s\S]*?transaction[\s\S]*?\}\)/
        );
    });

    test(`${name} rejects unsafe financial state`, () => {
        assert.match(
            source,
            /if \(!financialDecision\.allowed\)/
        );

        assert.ok(
            source.includes('DELIVERY_FINANCIAL_REVIEW_REQUIRED')
        );
    });
}

test('delivery guard precedes delivery mutation', () => {
    assert.ok(
        update.indexOf('financialGuard.inspect') <
        update.indexOf('await delivery.update(updates')
    );
});

test('delivery guard precedes COD settlement', () => {
    assert.ok(
        update.indexOf('financialGuard.inspect') <
        update.indexOf('await codPayment.update')
    );
});

test('delivery guard precedes invoice mutation', () => {
    assert.ok(
        update.indexOf('financialGuard.inspect') <
        update.indexOf('await invoice.update')
    );
});

test('delivery guard precedes status history mutation', () => {
    assert.ok(
        update.indexOf('financialGuard.inspect') <
        update.indexOf('await DeliveryStatusHistory.create')
    );
});

test('cancellation and returns use cancellation policy', () => {
    assert.match(
        update,
        /\['cancelled', 'returned'\]\.includes\(nextStatus\)/
    );
});

test('deletion uses delete financial policy', () => {
    assert.ok(deletion.includes("operation: 'delete'"));
});

test('deletion guard precedes destruction', () => {
    assert.ok(
        deletion.indexOf('financialGuard.inspect') <
        deletion.indexOf('await delivery.destroy')
    );
});

test('deletion is transactional', () => {
    assert.ok(
        deletion.includes('await delivery.destroy({ transaction })')
    );

    assert.ok(
        deletion.indexOf('await delivery.destroy') <
        deletion.indexOf('await transaction.commit')
    );
});

test('deletion supports rollback', () => {
    assert.ok(
        deletion.includes('await transaction.rollback()')
    );
});

test('permanent order deletion remains prohibited', () => {
    const orderController = fs.readFileSync(
        path.join(__dirname, '../controllers/orderController.js'),
        'utf8'
    );

    assert.match(
        orderController,
        /exports\.deleteOrder[\s\S]*?res\.status\(405\)/
    );
});

test('order controller retains strict mode directive', () => {
    const source = fs.readFileSync(
        path.join(__dirname, '../controllers/orderStatusController.js'),
        'utf8'
    );

    assert.ok(source.startsWith("'use strict';"));
});
