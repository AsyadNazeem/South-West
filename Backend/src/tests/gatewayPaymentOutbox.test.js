'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    deliverNext,
    MAX_ATTEMPTS
} = require('../services/gatewayPaymentOutbox');

function fixture({
    attempts = 0,
    available = true,
    affected = 1
} = {}) {
    const calls = [];
    const transaction = {};
    let committed = false;

    const sequelize = {
        async transaction(fn) {
            const result = await fn(transaction);
            committed = true;
            return result;
        },

        async query(sql, options = {}) {
            calls.push({ sql, options });

            if (sql.includes('SELECT payment_id')) {
                return available ? [{
                    payment_id: '10',
                    invoice_id: '20',
                    attempts
                }] : [];
            }

            if (!options.transaction) {
                assert.equal(committed, true);
                return [undefined, affected];
            }

            assert.equal(options.transaction, transaction);
            return [];
        }
    };

    return {
        sequelize,
        calls,
        committed: () => committed
    };
}

test('disabled without explicit transport', async () => {
    assert.equal(await deliverNext({}), 'disabled');
});

test('no eligible record returns idle', async () => {
    const f = fixture({ available: false });

    assert.equal(await deliverNext({
        sequelize: f.sequelize,
        transport: async () => assert.fail('Unexpected send')
    }), 'idle');
});

test('successful delivery uses stable idempotency key', async () => {
    const f = fixture();

    assert.equal(await deliverNext({
        sequelize: f.sequelize,
        transport: async payload => {
            assert.equal(f.committed(), true);

            assert.deepEqual(payload, {
                paymentId: '10',
                invoiceId: '20',
                idempotencyKey:
                    'gateway-payment-confirmed:10'
            });
        }
    }), 'sent');

    assert.match(
        f.calls.at(-1).sql,
        /status='sent'/
    );
});

for (let attempts = 0; attempts < MAX_ATTEMPTS - 1; attempts++) {
    test(`failed attempt ${attempts + 1} schedules retry`, async () => {
        const f = fixture({ attempts });

        assert.equal(await deliverNext({
            sequelize: f.sequelize,
            transport: async () => {
                throw new Error('Synthetic transport failure');
            }
        }), 'retry');

        assert.match(
            f.calls.at(-1).sql,
            /status='pending'/
        );
    });
}

test('final failed attempt becomes terminal', async () => {
    const f = fixture({
        attempts: MAX_ATTEMPTS - 1
    });

    assert.equal(await deliverNext({
        sequelize: f.sequelize,
        transport: async () => {
            throw new Error('Synthetic failure');
        }
    }), 'failed');

    assert.match(
        f.calls.at(-1).sql,
        /status='failed'/
    );
});

test('final successful attempt remains successful', async () => {
    const f = fixture({
        attempts: MAX_ATTEMPTS - 1
    });

    assert.equal(await deliverNext({
        sequelize: f.sequelize,
        transport: async () => {}
    }), 'sent');
});

test('lost claim cannot acknowledge another worker', async () => {
    const f = fixture({ affected: 0 });

    assert.equal(await deliverNext({
        sequelize: f.sequelize,
        transport: async () => {}
    }), 'lease_lost');

    assert.match(
        f.calls.at(-1).sql,
        /claim_token=\?/
    );
});

test('expired exhausted claims are marked failed', async () => {
    const f = fixture({ available: false });

    await deliverNext({
        sequelize: f.sequelize,
        transport: async () => {}
    });

    assert.match(f.calls[0].sql, /status='failed'/);
    assert.match(f.calls[0].sql, /attempts >= \?/);

    assert.deepEqual(
        f.calls[0].options.replacements,
        [MAX_ATTEMPTS]
    );
});

test('claim selection excludes exhausted records', async () => {
    const f = fixture();

    await deliverNext({
        sequelize: f.sequelize,
        transport: async () => {}
    });

    const selection = f.calls.find(
        call => call.sql.includes('SELECT payment_id')
    );

    assert.match(selection.sql, /attempts < \?/);
    assert.match(selection.sql, /FOR UPDATE SKIP LOCKED/);
});

test('claim and acknowledgement share ownership token', async () => {
    const f = fixture();

    await deliverNext({
        sequelize: f.sequelize,
        transport: async () => {}
    });

    const claim = f.calls.find(
        call => call.sql.includes('attempts=attempts+1')
    );

    const acknowledgement = f.calls.at(-1);

    assert.equal(
        claim.options.replacements[0],
        acknowledgement.options.replacements[1]
    );
});
