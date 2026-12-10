'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const {
    createGatewayRecovery
} = require('../services/gatewayRecoveryService');

const checkoutToken = 'a'.repeat(64);
const recoveryToken = 'b'.repeat(64);
const timestamp = Date.UTC(2026, 11, 10);

function fixture() {
    const queries = [];

    const transaction = {
        LOCK: { UPDATE: 'UPDATE' }
    };

    const order = {
        id: '10',
        order_type: 'online',
        customer_id: null
    };

    const payment = {
        id: '20',
        payment_method: 'card'
    };

    const session = {
        id: '30',
        consumed_at: new Date(timestamp - 1000),
        expires_at: new Date(timestamp + 60000)
    };

    const models = {
        sequelize: {
            async transaction(callback) {
                return callback(transaction);
            },

            async query(sql, options) {
                queries.push({ sql, options });

                if (sql.includes('SELECT id')) {
                    return [[{ id: '1' }]];
                }

                return [];
            }
        },

        Order: {
            async findByPk() {
                return order;
            }
        },

        Payment: {
            async findAll() {
                return [payment];
            }
        },

        GuestCheckoutSession: {
            async findOne() {
                return session;
            }
        },

        GuestCheckoutIdempotency: {
            async findOne() {
                return { order_id: '10' };
            }
        }
    };

    const service = createGatewayRecovery({
        models,
        enabled: true,
        now: () => timestamp
    });

    return {
        models,
        service,
        queries,
        transaction,
        order,
        payment,
        session
    };
}

function issue(f, changes = {}) {
    return f.service.issue({
        orderId: '10',
        checkoutToken,
        ...changes
    });
}

function authorize(f, changes = {}) {
    return f.service.authorize({
        orderId: '10',
        recoveryToken,
        transaction: f.transaction,
        ...changes
    });
}

test('recovery service disabled by default', () => {
    assert.throws(
        () => createGatewayRecovery({}),
        { code: 'RECOVERY_UNAVAILABLE' }
    );
});

test('valid guest order receives random recovery credential', async () => {
    const f = fixture();
    const result = await issue(f);

    assert.equal(result.orderId, '10');
    assert.match(result.recoveryToken, /^[a-f0-9]{64}$/);

    assert.equal(
        Date.parse(result.expiresAt),
        timestamp + 30 * 86400000
    );
});

test('only credential hash is persisted', async () => {
    const f = fixture();
    const result = await issue(f);

    const insert = f.queries.find(
        row => row.sql.includes('INSERT INTO')
    );

    const expected = createHash('sha256')
        .update(result.recoveryToken)
        .digest('hex');

    assert.equal(
        insert.options.replacements.tokenHash,
        expected
    );

    assert.equal(
        JSON.stringify(f.queries).includes(
            result.recoveryToken
        ),
        false
    );
});

test('replacement revokes previous credentials first', async () => {
    const f = fixture();
    await issue(f);

    assert.match(f.queries[0].sql, /UPDATE/);
    assert.match(f.queries[1].sql, /INSERT INTO/);

    for (const query of f.queries) {
        assert.equal(
            query.options.transaction,
            f.transaction
        );
    }
});

test('separate issuance creates distinct credentials', async () => {
    const f = fixture();

    const first = await issue(f);
    const second = await issue(f);

    assert.notEqual(
        first.recoveryToken,
        second.recoveryToken
    );
});

test('invalid checkout token cannot issue recovery', async () => {
    const f = fixture();

    await assert.rejects(
        issue(f, { checkoutToken: 'invalid' }),
        { code: 'RECOVERY_UNAVAILABLE' }
    );

    assert.equal(f.queries.length, 0);
});

test('unsafe order identifiers are rejected', async () => {
    const f = fixture();

    for (const orderId of [
        '0',
        '-1',
        '18446744073709551616',
        Number.MAX_SAFE_INTEGER + 1,
        ['10']
    ]) {
        await assert.rejects(
            issue(f, { orderId }),
            { code: 'RECOVERY_UNAVAILABLE' }
        );
    }

    assert.equal(f.queries.length, 0);
});

test('registered customer order cannot use guest recovery', async () => {
    const f = fixture();
    f.order.customer_id = '50';

    await assert.rejects(
        issue(f),
        { code: 'RECOVERY_UNAVAILABLE' }
    );
});

test('COD order cannot issue recovery credential', async () => {
    const f = fixture();
    f.payment.payment_method = 'cash';

    await assert.rejects(
        issue(f),
        { code: 'RECOVERY_UNAVAILABLE' }
    );
});

test('expired checkout session cannot issue recovery', async () => {
    const f = fixture();
    f.session.expires_at = new Date(timestamp);

    await assert.rejects(
        issue(f),
        { code: 'RECOVERY_UNAVAILABLE' }
    );

    assert.equal(f.queries.length, 0);
});

test('unconsumed checkout session cannot issue recovery', async () => {
    const f = fixture();
    f.session.consumed_at = null;

    await assert.rejects(
        issue(f),
        { code: 'RECOVERY_UNAVAILABLE' }
    );
});

test('unrelated checkout session cannot issue recovery', async () => {
    const f = fixture();

    f.models.GuestCheckoutIdempotency.findOne =
        async () => null;

    await assert.rejects(
        issue(f),
        { code: 'RECOVERY_UNAVAILABLE' }
    );
});

test('authorization requires caller transaction', async () => {
    const f = fixture();

    await assert.rejects(
        authorize(f, { transaction: undefined }),
        { code: 'RECOVERY_UNAVAILABLE' }
    );

    assert.equal(f.queries.length, 0);
});

test('authorization is order scoped and read only', async () => {
    const f = fixture();

    assert.equal(await authorize(f), true);
    assert.equal(f.queries.length, 1);

    const query = f.queries[0];

    assert.match(query.sql, /SELECT id/);
    assert.match(query.sql, /order_id = :orderId/);
    assert.match(query.sql, /revoked_at IS NULL/);
    assert.match(query.sql, /expires_at > :currentTime/);

    assert.equal(
        query.options.replacements.orderId,
        '10'
    );

    assert.equal(
        query.options.transaction,
        f.transaction
    );

    assert.equal(
        query.options.replacements.tokenHash,
        createHash('sha256')
            .update(recoveryToken)
            .digest('hex')
    );
});

test('missing recovery credential is rejected', async () => {
    const f = fixture();
    f.models.sequelize.query = async () => [[]];

    await assert.rejects(
        authorize(f),
        { code: 'RECOVERY_UNAVAILABLE' }
    );
});

test('malformed recovery credential is rejected', async () => {
    const f = fixture();

    await assert.rejects(
        authorize(f, { recoveryToken: 'invalid' }),
        { code: 'RECOVERY_UNAVAILABLE' }
    );

    assert.equal(f.queries.length, 0);
});

test('database errors are sanitized', async () => {
    const f = fixture();

    f.models.sequelize.query = async () => {
        throw new Error('private SQL details');
    };

    await assert.rejects(
        authorize(f),
        {
            code: 'RECOVERY_UNAVAILABLE',
            message: 'RECOVERY_UNAVAILABLE'
        }
    );

    await assert.rejects(
        issue(f),
        {
            code: 'RECOVERY_UNAVAILABLE',
            message: 'RECOVERY_UNAVAILABLE'
        }
    );
});

test('service exposes no financial operations', () => {
    const f = fixture();

    assert.deepEqual(
        Object.keys(f.service).sort(),
        ['authorize', 'issue']
    );

    assert.equal(Object.isFrozen(f.service), true);
});
