'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    createGatewayReconciliation
} = require('../services/gatewayReconciliationService');

const digest = 'a'.repeat(64);
const transaction = {};
const timestamp = Date.UTC(2026, 11, 10);

function fixture() {
    const calls = [];

    const sequelize = {
        async query(sql, options) {
            calls.push({ sql, options });

            if (/SELECT id/.test(sql)) {
                return [{ id: 1 }];
            }

            return [];
        }
    };

    const service = createGatewayReconciliation({
        sequelize,
        enabled: true,
        now: () => timestamp
    });

    return { service, sequelize, calls };
}

function input(changes = {}) {
    return {
        kind: 'payment',
        digest,
        reason: 'AMOUNT_MISMATCH',
        transaction,
        ...changes
    };
}

test('reconciliation is disabled by default', () => {
    assert.throws(
        () => createGatewayReconciliation({
            sequelize: { query() {} }
        }),
        { code: 'RECONCILIATION_UNAVAILABLE' }
    );
});

test('live reconciliation remains disabled', () => {
    assert.throws(
        () => createGatewayReconciliation({
            enabled: true,
            environment: 'live',
            sequelize: { query() {} }
        }),
        { code: 'RECONCILIATION_UNAVAILABLE' }
    );
});

test('records payment evidence discrepancy', async () => {
    const { service, calls } = fixture();

    assert.deepEqual(
        await service.record(input()),
        {
            status: 'needs_reconciliation',
            reason: 'AMOUNT_MISMATCH'
        }
    );

    assert.equal(calls.length, 2);

    assert.match(
        calls[0].sql,
        /FROM gateway_payment_evidence/
    );

    assert.match(calls[0].sql, /FOR UPDATE/);

    assert.match(
        calls[1].sql,
        /INSERT INTO gateway_reconciliation/
    );
});

test('records refund evidence discrepancy', async () => {
    const { service, calls } = fixture();

    await service.record(input({
        kind: 'refund',
        reason: 'LATE_REFUND_SUCCESS'
    }));

    assert.match(
        calls[0].sql,
        /FROM gateway_refund_evidence/
    );

    assert.equal(
        calls[1].options.replacements.kind,
        'refund'
    );
});

test('all queries use the caller transaction', async () => {
    const { service, calls } = fixture();

    await service.record(input());

    for (const call of calls) {
        assert.equal(
            call.options.transaction,
            transaction
        );

        assert.equal(call.options.logging, false);
    }
});

test('duplicate reasons use an idempotent upsert', async () => {
    const { service, calls } = fixture();

    await service.record(input());
    await service.record(input());

    assert.match(
        calls[1].sql,
        /ON DUPLICATE KEY UPDATE/
    );

    assert.match(
        calls[1].sql,
        /GREATEST/
    );

    assert.deepEqual(
        calls[1].options.replacements,
        calls[3].options.replacements
    );
});

test('reason and digest use bound replacements', async () => {
    const { service, calls } = fixture();

    await service.record(input());

    assert.equal(
        calls[1].options.replacements.digest,
        digest
    );

    assert.equal(
        calls[1].options.replacements.reason,
        'AMOUNT_MISMATCH'
    );

    assert.equal(
        calls[1].options.replacements.environment,
        'sandbox'
    );
});

for (const [name, changes] of [
    ['unknown evidence kind', { kind: 'other' }],
    ['inherited evidence kind', { kind: 'toString' }],
    ['malicious evidence kind', {
        kind: 'payment; DROP TABLE orders'
    }],
    ['invalid digest', { digest: 'invalid' }],
    ['uppercase digest', { digest: 'A'.repeat(64) }],
    ['invalid reason', { reason: 'invalid reason' }],
    ['oversized reason', { reason: 'A'.repeat(65) }],
    ['missing transaction', { transaction: null }],
    ['finished transaction', {
        transaction: { finished: 'commit' }
    }]
]) {
    test(`rejects ${name}`, async () => {
        const { service, calls } = fixture();

        await assert.rejects(
            service.record(input(changes)),
            { code: 'RECONCILIATION_UNAVAILABLE' }
        );

        assert.equal(calls.length, 0);
    });
}

test('missing evidence cannot create journal entry', async () => {
    const { service, sequelize } = fixture();

    let count = 0;

    sequelize.query = async () => {
        count++;
        return [];
    };

    await assert.rejects(
        service.record(input()),
        { code: 'RECONCILIATION_UNAVAILABLE' }
    );

    assert.equal(count, 1);
});

test('database errors are sanitized', async () => {
    const { service, sequelize } = fixture();

    sequelize.query = async () => {
        throw new Error('Private database details');
    };

    await assert.rejects(
        service.record(input()),
        error => {
            assert.equal(
                error.code,
                'RECONCILIATION_UNAVAILABLE'
            );

            assert.equal(
                error.message,
                'Reconciliation unavailable'
            );

            return true;
        }
    );
});

test('invalid clock cannot create journal entry', async () => {
    const { sequelize, calls } = fixture();

    const service = createGatewayReconciliation({
        sequelize,
        enabled: true,
        now: () => NaN
    });

    await assert.rejects(
        service.record(input()),
        { code: 'RECONCILIATION_UNAVAILABLE' }
    );

    assert.equal(calls.length, 0);
});

test('service exposes no financial mutation operation', () => {
    const { service } = fixture();

    assert.deepEqual(
        Object.keys(service),
        ['record']
    );

    assert.equal(Object.isFrozen(service), true);
});

test('live journal accepts only payment evidence on a verified transaction', async () => {
    const { liveEnv, identity } = require('./fixtures/payableLiveFixture');
    const calls = [];
    const db = { async query(sql, options) {
        calls.push({ sql, options });
        if (sql.includes('CURRENT_USER')) return [[identity], {}];
        if (sql.includes('SELECT id')) return [{ id: 1 }];
        return [];
    } };
    const tx = { sequelize: db };
    const journal = createGatewayReconciliation({
        enabled: true, environment: 'live', env: liveEnv(), sequelize: db
    });
    assert.equal((await journal.record(input({ transaction: tx }))).status, 'needs_reconciliation');
    assert.equal(calls.length, 3);
    assert.equal(calls[1].options.replacements.environment, 'live');
    assert.ok(calls.every(call => call.options.transaction === tx));
    await assert.rejects(journal.record(input({ kind: 'refund', transaction: tx })),
        { code: 'RECONCILIATION_UNAVAILABLE' });
    await assert.rejects(journal.record(input({ transaction: {} })),
        { code: 'RECONCILIATION_UNAVAILABLE' });
    assert.equal(calls.length, 3);
});
