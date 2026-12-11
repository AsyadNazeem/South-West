'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    settlementConflictReason,
    runSettlementWithConflictRecovery
} = require('../services/gatewaySettlementConflict');

function duplicate(key) {
    const error = new Error('Database constraint violation');

    error.original = {
        code: 'ER_DUP_ENTRY',
        errno: 1062,
        sqlMessage:
            `Duplicate entry 'private-reference' for key '${key}'`
    };

    return error;
}

const cases = [
    [
        'payment',
        'uq_gateway_order_ref',
        'DUPLICATE_PROVIDER_ORDER_REFERENCE'
    ],
    [
        'payment',
        'gateway_payment_attempts.uq_gateway_transaction',
        'DUPLICATE_PROVIDER_TRANSACTION_REFERENCE'
    ],
    [
        'refund',
        'gateway_refunds.uq_gateway_refund_tx',
        'DUPLICATE_PROVIDER_REFUND_REFERENCE'
    ]
];

for (const [kind, key, reason] of cases) {
    test(`recognizes ${key}`, () => {
        assert.equal(
            settlementConflictReason(duplicate(key), kind),
            reason
        );
    });

    test(`rolls back before journaling ${key}`, async () => {
        const events = [];
        const digest = 'a'.repeat(64);
        let count = 0;

        const sequelize = {
            async transaction(callback) {
                const id = ++count;
                events.push(`begin:${id}`);

                try {
                    const result = await callback({ id });
                    events.push(`commit:${id}`);
                    return result;
                } catch (error) {
                    events.push(`rollback:${id}`);
                    throw error;
                }
            }
        };

        const result = await runSettlementWithConflictRecovery({
            kind,
            digest,
            sequelize,

            async execute(transaction) {
                assert.equal(transaction.id, 1);
                throw duplicate(key);
            },

            async persistReconciliation(
                receivedDigest,
                decision,
                transaction
            ) {
                assert.equal(transaction.id, 2);
                assert.equal(receivedDigest, digest);

                assert.deepEqual(decision, {
                    status: 'needs_reconciliation',
                    reason
                });

                events.push('journal');
                return decision;
            }
        });

        assert.deepEqual(events, [
            'begin:1',
            'rollback:1',
            'begin:2',
            'journal',
            'commit:2'
        ]);

        assert.equal(result.reason, reason);

        assert.equal(
            JSON.stringify(result).includes('private-reference'),
            false
        );
    });
}

for (const key of [
    'PRIMARY',
    'uq_gateway_blocking_payment',
    'merchant_invoice_ref',
    'refund_ref',
    'unrelated_constraint'
]) {
    test(`does not misclassify ${key}`, () => {
        assert.equal(
            settlementConflictReason(duplicate(key), 'payment'),
            null
        );
    });
}

test('payment cannot classify refund constraint', () => {
    assert.equal(
        settlementConflictReason(
            duplicate('uq_gateway_refund_tx'),
            'payment'
        ),
        null
    );
});

test('refund cannot classify payment constraint', () => {
    assert.equal(
        settlementConflictReason(
            duplicate('uq_gateway_transaction'),
            'refund'
        ),
        null
    );
});

test('ordinary database failure is not a duplicate', () => {
    assert.equal(
        settlementConflictReason(
            new Error('Connection unavailable'),
            'payment'
        ),
        null
    );
});

test('unsupported evidence kind fails classification', () => {
    assert.equal(
        settlementConflictReason(
            duplicate('uq_gateway_transaction'),
            'unknown'
        ),
        null
    );
});

test('successful settlement is returned unchanged', async () => {
    const expected = { status: 'settled' };

    const result = await runSettlementWithConflictRecovery({
        kind: 'payment',
        digest: 'a'.repeat(64),
        sequelize: {
            transaction: callback => callback({})
        },
        execute: async () => expected,
        persistReconciliation: async () => {
            assert.fail('Unexpected reconciliation');
        }
    });

    assert.equal(result, expected);
});

test('unexpected errors propagate without false reconciliation', async () => {
    const failure = new Error('Unexpected failure');

    await assert.rejects(
        runSettlementWithConflictRecovery({
            kind: 'payment',
            digest: 'a'.repeat(64),
            sequelize: {
                transaction: callback => callback({})
            },
            execute: async () => {
                throw failure;
            },
            persistReconciliation: async () => {
                assert.fail('Unexpected reconciliation');
            }
        }),
        error => error === failure
    );
});

test('journal failure cannot report successful recovery', async () => {
    await assert.rejects(
        runSettlementWithConflictRecovery({
            kind: 'payment',
            digest: 'a'.repeat(64),
            sequelize: {
                transaction: callback => callback({})
            },
            execute: async () => {
                throw duplicate('uq_gateway_transaction');
            },
            persistReconciliation: async () => {
                throw new Error('RECONCILIATION_UNAVAILABLE');
            }
        }),
        /RECONCILIATION_UNAVAILABLE/
    );
});

test('repeated InnoDB deadlocks journal one conflict after both settlement transactions end', async () => {
    let runs = 0;
    const deadlock = Object.assign(new Error(), { original: { code: 'ER_LOCK_DEADLOCK', errno: 1213 } });
    const result = await runSettlementWithConflictRecovery({
        sequelize: { transaction: fn => fn({}) }, kind: 'payment', digest: 'fixture',
        execute: () => { runs++; throw deadlock; },
        persistReconciliation: (_digest, decision) => decision
    });
    assert.equal(runs, 2);
    assert.deepEqual(result, { status: 'needs_reconciliation', reason: 'SETTLEMENT_DEADLOCK' });
});
