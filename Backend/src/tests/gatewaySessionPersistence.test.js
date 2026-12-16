'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { gatewayLifecycle } = require('../services/gatewayLifecycleService');
const { decryptIndicator } = require('../services/gatewaySessionCrypto');

const env = {
    PAYABLE_SESSION_ENCRYPTION_KEY: 'ab'.repeat(32)
};

const session = {
    uid: 'fixture-session-123',
    statusIndicator: 'fixture-indicator'
};

function fixture(status = 'session_requested') {
    let writes = 0;

    const row = {
        id: '123',
        provider: 'payable',
        environment: 'sandbox',
        provenance: 'payable_direct_sandbox',
        status,
        async update(changes) {
            writes++;
            Object.assign(this, changes);
            return this;
        }
    };

    const Attempt = {
        async findOne() { return row; },
        unscoped() { return this; }
    };

    const models = {
        GatewayPaymentAttempt: Attempt,
        sequelize: {
            async transaction(fn) {
                return fn({ LOCK: { UPDATE: 'UPDATE' } });
            }
        }
    };

    const lifecycle = gatewayLifecycle(models, {
        provider: 'payable',
        environment: 'sandbox'
    });

    return {
        row,
        lifecycle,
        writes: () => writes,
        persist: (value = session, key = env) =>
            lifecycle.persistDirectSession('123', value, key)
    };
}

test('persists encrypted credentials and awaiting status', async () => {
    const f = fixture();

    assert.deepEqual(await f.persist(), {
        status: 'awaiting_payment'
    });

    assert.equal(f.row.provider_session_uid, session.uid);

    assert.notEqual(
        f.row.provider_status_indicator,
        session.statusIndicator
    );

    assert.equal(decryptIndicator(
        f.row.provider_status_indicator,
        'payable:sandbox:123:' + session.uid,
        env
    ), session.statusIndicator);

    assert.equal(f.writes(), 1);
});

test('duplicate session persistence is idempotent', async () => {
    const f = fixture();

    await f.persist();
    await f.persist();

    assert.equal(f.writes(), 1);
});

test('conflicting session UID is rejected', async () => {
    const f = fixture();

    await f.persist();

    await assert.rejects(
        f.persist({ ...session, uid: 'different-uid' }),
        /SESSION_REFERENCE_CONFLICT/
    );

    assert.equal(f.writes(), 1);
});

test('conflicting indicator is rejected', async () => {
    const f = fixture();

    await f.persist();

    await assert.rejects(
        f.persist({ ...session, statusIndicator: 'different' }),
        /SESSION_REFERENCE_CONFLICT/
    );

    assert.equal(f.writes(), 1);
});

test('early confirmation is never downgraded', async () => {
    const f = fixture('confirmed');

    assert.deepEqual(await f.persist(), {
        status: 'confirmed'
    });

    assert.equal(f.row.status, 'confirmed');
    assert.equal(f.writes(), 1);
});

test('terminal and unknown states reject persistence', async () => {
    for (const status of [
        'failed', 'cancelled', 'expired', 'unknown'
    ]) {
        const f = fixture(status);

        await assert.rejects(
            f.persist(),
            /SESSION_STATE_INVALID/
        );

        assert.equal(f.writes(), 0);
    }
});

test('invalid encryption key prevents persistence', async () => {
    const f = fixture();

    await assert.rejects(
        f.persist(session, {}),
        /SESSION_ENCRYPTION_KEY_INVALID/
    );

    assert.equal(f.writes(), 0);
});

test('non-Direct provenance is rejected', async () => {
    const f = fixture();

    f.row.provenance = 'synthetic_test';

    await assert.rejects(
        f.persist(),
        /SESSION_SCOPE_INVALID/
    );

    assert.equal(f.writes(), 0);
});
