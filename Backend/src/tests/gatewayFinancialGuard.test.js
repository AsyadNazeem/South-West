'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    evaluateGatewayFinancialState: evaluate,
    createGatewayFinancialGuard
} = require('../services/gatewayFinancialGuard');

function fixture() {
    return {
        order: {
            id: '1',
            order_type: 'online',
            payment_status: 'paid',
            total_amount: '100.00'
        },
        payments: [{
            id: '2',
            order_id: '1',
            payment_method: 'card',
            payment_status: 'paid',
            amount: '100.00',
            transaction_reference: 'provider-tx-1'
        }],
        attempts: [{
            id: '3',
            order_id: '1',
            payment_id: '2',
            provider: 'payable',
            environment: 'sandbox',
            currency: 'LKR',
            expected_amount: '100.00',
            status: 'confirmed',
            provider_order_id: 'provider-order-1',
            provider_transaction_id: 'provider-tx-1'
        }],
        refunds: [],
        operation: 'fulfill'
    };
}

function refund(amount, status = 'completed') {
    return {
        id: '4',
        attempt_id: '3',
        provider: 'payable',
        environment: 'sandbox',
        amount,
        status,
        provider_refund_transaction_id: 'refund-tx-1'
    };
}

function check(name, modify, allowed, reason) {
    test(name, () => {
        const state = fixture();
        modify(state);

        assert.deepEqual(evaluate(state), {
            allowed,
            reason
        });
    });
}

check('confirmed card can be fulfilled',
    () => {}, true, 'GATEWAY_PAYMENT_CONFIRMED');

check('COD preserves existing fulfillment workflow',
    s => {
        s.payments[0].payment_method = 'cash';
        s.attempts = [];
    }, true, 'NON_GATEWAY_ORDER');

check('COD preserves existing cancellation workflow',
    s => {
        s.operation = 'cancel';
        s.payments[0].payment_method = 'cash';
        s.attempts = [];
    }, true, 'NON_GATEWAY_ORDER');

check('COD preserves existing deletion rules',
    s => {
        s.operation = 'delete';
        s.payments[0].payment_method = 'cash';
        s.attempts = [];
    }, true, 'NON_GATEWAY_ORDER');

check('gateway order deletion is blocked',
    s => { s.operation = 'delete'; },
    false, 'GATEWAY_HISTORY_PROTECTED');

check('paid card cancellation requires refund',
    s => { s.operation = 'cancel'; },
    false, 'REFUND_REQUIRED');

function notInitiated(s) {
    s.attempts = [];
    s.order.payment_status = 'unpaid';
    s.payments[0].payment_status = 'pending';
    s.payments[0].transaction_reference = null;
}

check('uninitiated card may be cancelled',
    s => {
        notInitiated(s);
        s.operation = 'cancel';
    }, true, 'PAYMENT_NOT_INITIATED');

check('uninitiated card cannot be fulfilled',
    notInitiated, false, 'PAYMENT_NOT_VERIFIED');

for (const status of [
    'created',
    'session_requested',
    'awaiting_payment',
    'unknown',
    'failed',
    'cancelled',
    'expired'
]) {
    for (const operation of ['fulfill', 'cancel']) {
        check(`${status} blocks ${operation}`,
            s => {
                s.attempts[0].status = status;
                s.operation = operation;
            }, false, 'GATEWAY_OUTCOME_REQUIRES_REVIEW');
    }
}

check('paid without attempt is rejected',
    s => { s.attempts = []; },
    false, 'MISSING_GATEWAY_ATTEMPT');

check('mixed payment methods are rejected',
    s => {
        s.payments.push({
            ...s.payments[0],
            id: '9',
            payment_method: 'cash'
        });
    }, false, 'INCONSISTENT_GATEWAY_RECORDS');

check('multiple attempts are rejected',
    s => {
        s.attempts.push({ ...s.attempts[0], id: '9' });
    }, false, 'INCONSISTENT_GATEWAY_RECORDS');

check('orphan gateway history is rejected',
    s => { s.payments[0].payment_method = 'cash'; },
    false, 'ORPHAN_GATEWAY_RECORDS');

check('foreign payment association is rejected',
    s => { s.payments[0].order_id = '9'; },
    false, 'INVALID_FINANCIAL_ASSOCIATION');

check('foreign attempt association is rejected',
    s => { s.attempts[0].payment_id = '9'; },
    false, 'INVALID_GATEWAY_ATTEMPT');

check('wrong currency is rejected',
    s => { s.attempts[0].currency = 'USD'; },
    false, 'INVALID_GATEWAY_ATTEMPT');

check('wrong provider is rejected',
    s => { s.attempts[0].provider = 'other'; },
    false, 'INVALID_GATEWAY_ATTEMPT');

check('one cent payment mismatch is rejected',
    s => { s.payments[0].amount = '99.99'; },
    false, 'PAYMENT_AMOUNT_MISMATCH');

check('one cent attempt mismatch is rejected',
    s => { s.attempts[0].expected_amount = '99.99'; },
    false, 'INVALID_GATEWAY_ATTEMPT');

check('missing provider reference is rejected',
    s => { s.attempts[0].provider_order_id = null; },
    false, 'GATEWAY_REFERENCE_MISMATCH');

check('different transaction reference is rejected',
    s => { s.payments[0].transaction_reference = 'different'; },
    false, 'GATEWAY_REFERENCE_MISMATCH');

check('inconsistent payment status is rejected',
    s => { s.payments[0].payment_status = 'pending'; },
    false, 'FINANCIAL_STATUS_MISMATCH');

check('pending refund blocks fulfillment',
    s => { s.refunds = [refund('10.00', 'pending')]; },
    false, 'REFUND_OUTCOME_REQUIRES_REVIEW');

check('unknown refund blocks cancellation',
    s => {
        s.refunds = [refund('10.00', 'unknown')];
        s.operation = 'cancel';
    }, false, 'REFUND_OUTCOME_REQUIRES_REVIEW');

function partialRefund(s) {
    s.refunds = [refund('25.00')];
    s.order.payment_status = 'partially_refunded';
    s.payments[0].payment_status = 'partially_refunded';
}

check('partial refund blocks fulfillment',
    partialRefund, false, 'REFUNDED_ORDER_NOT_FULFILLABLE');

check('partial refund blocks cancellation',
    s => {
        partialRefund(s);
        s.operation = 'cancel';
    }, false, 'REFUND_REQUIRED');

function fullRefund(s) {
    s.refunds = [refund('100.00')];
    s.order.payment_status = 'refunded';
    s.payments[0].payment_status = 'refunded';
}

check('full refund permits cancellation',
    s => {
        fullRefund(s);
        s.operation = 'cancel';
    }, true, 'FULL_REFUND_CONFIRMED');

check('full refund blocks fulfillment',
    fullRefund, false, 'REFUNDED_ORDER_NOT_FULFILLABLE');

check('failed refund does not alter confirmed payment',
    s => { s.refunds = [refund('10.00', 'failed')]; },
    true, 'GATEWAY_PAYMENT_CONFIRMED');

check('refund from another environment is rejected',
    s => {
        s.refunds = [{
            ...refund('10.00'),
            environment: 'live'
        }];
    }, false, 'INVALID_REFUND_ASSOCIATION');

check('duplicate refund record is rejected',
    s => {
        s.refunds = [refund('10.00'), refund('10.00')];
    }, false, 'INVALID_REFUND_ASSOCIATION');

check('excessive reservations are rejected',
    s => {
        s.refunds = [
            refund('60.00', 'pending'),
            { ...refund('50.00', 'unknown'), id: '5' }
        ];
    }, false, 'REFUND_AMOUNT_EXCEEDED');

check('unknown operation fails closed',
    s => { s.operation = 'override'; },
    false, 'INVALID_OPERATION');

test('guard reads financial records using ordered transaction locks',
    async () => {
        const state = fixture();
        const calls = [];

        const transaction = {
            LOCK: { UPDATE: 'UPDATE' }
        };

        const model = (name, records) => ({
            findAll: async options => {
                calls.push(name);

                assert.equal(options.transaction, transaction);
                assert.equal(options.lock, 'UPDATE');
                assert.deepEqual(options.order, [['id', 'ASC']]);

                return records;
            }
        });

        const guard = createGatewayFinancialGuard({
            models: {
                Payment: model('payment', state.payments),
                GatewayPaymentAttempt: model(
                    'attempt', state.attempts
                ),
                GatewayRefund: model('refund', state.refunds)
            }
        });

        const result = await guard.inspect({
            order: state.order,
            operation: 'fulfill',
            transaction
        });

        assert.equal(result.allowed, true);
        assert.deepEqual(calls, ['payment', 'attempt', 'refund']);

        await assert.rejects(
            guard.inspect({
                order: state.order,
                operation: 'fulfill'
            }),
            /FINANCIAL_GUARD_TRANSACTION_REQUIRED/
        );
    });

test('production fulfillment rejects confirmed sandbox records', () => {
    const previous = process.env.NODE_ENV;
    try {
        process.env.NODE_ENV = 'production';
        assert.equal(evaluate(fixture()).reason, 'GATEWAY_ENVIRONMENT_MISMATCH');
    } finally {
        if (previous === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previous;
    }
});
