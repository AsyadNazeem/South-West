'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    claimAttempt,
    selectEligibleAttempt,
    verifyReturnAttempt
} = require('../services/gatewayReturnVerification');

const order = {
    id: 21,
    order_type: 'online',
    status: 'pending',
    payment_status: 'unpaid'
};

const payment = {
    id: 16,
    order_id: 21,
    payment_method: 'card',
    payment_status: 'pending'
};

const attempt = {
    id: 9,
    order_id: 21,
    payment_id: 16,
    provider: 'payable',
    environment: 'live',
    provenance: 'live_provider',
    currency: 'LKR',
    status: 'awaiting_payment',
    provider_session_uid: 'TEST_SESSION',
    provider_status_indicator: 'TEST_INDICATOR'
};

test('accepts eligible pending card attempt', () => {
    assert.equal(
        selectEligibleAttempt(order, payment, [attempt]),
        attempt
    );
});

test('excludes paid orders', () => {
    assert.equal(
        selectEligibleAttempt(
            { ...order, payment_status: 'paid' },
            payment,
            [attempt]
        ),
        null
    );
});

test('excludes cancelled orders', () => {
    assert.equal(
        selectEligibleAttempt(
            { ...order, status: 'cancelled' },
            payment,
            [attempt]
        ),
        null
    );
});

test('excludes COD payments', () => {
    assert.equal(
        selectEligibleAttempt(
            order,
            { ...payment, payment_method: 'cash' },
            [attempt]
        ),
        null
    );
});

test('excludes sandbox attempts', () => {
    assert.equal(
        selectEligibleAttempt(order, payment, [
            { ...attempt, environment: 'sandbox' }
        ]),
        null
    );
});

test('excludes unrelated orders', () => {
    assert.equal(
        selectEligibleAttempt(order, payment, [
            { ...attempt, order_id: 999 }
        ]),
        null
    );
});

test('excludes unrelated payments', () => {
    assert.equal(
        selectEligibleAttempt(order, payment, [
            { ...attempt, payment_id: 999 }
        ]),
        null
    );
});

test('excludes ambiguous multiple attempts', () => {
    assert.equal(
        selectEligibleAttempt(order, payment, [
            attempt,
            { ...attempt, id: 10 }
        ]),
        null
    );
});

test('excludes missing provider session', () => {
    assert.equal(
        selectEligibleAttempt(order, payment, [
            { ...attempt, provider_session_uid: null }
        ]),
        null
    );
});

test('excludes already confirmed attempts', () => {
    assert.equal(
        selectEligibleAttempt(order, payment, [
            { ...attempt, status: 'confirmed' }
        ]),
        null
    );
});

test('persistent polling window prevents repeat claims', t => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'payable-return-')
    );

    t.after(() => fs.rmSync(directory, {
        recursive: true,
        force: true
    }));

    assert.equal(
        claimAttempt(9, { directory, now: 60000 }),
        true
    );

    assert.equal(
        claimAttempt(9, { directory, now: 60001 }),
        false
    );

    assert.equal(
        claimAttempt(9, { directory, now: 90000 }),
        true
    );

    assert.equal(
        claimAttempt(10, { directory, now: 90000 }),
        true
    );
});

test('invalid attempt identifiers are rejected', () => {
    assert.throws(
        () => claimAttempt('../invalid'),
        /INVALID_ATTEMPT_ID/
    );
});

test('no eligible attempt makes no provider request', async () => {
    const result = await verifyReturnAttempt({
        attempt: null,
        check: async () => assert.fail('Unexpected request'),
        settle: async () => assert.fail('Unexpected settlement')
    });

    assert.deepEqual(result, {
        checked: false,
        settled: false
    });
});

test('cooldown prevents provider requests', async () => {
    const result = await verifyReturnAttempt({
        attempt,
        claim: () => false,
        check: async () => assert.fail('Unexpected request'),
        settle: async () => assert.fail('Unexpected settlement')
    });

    assert.equal(result.checked, false);
});

for (const status of [
    'not_confirmed',
    'session_expired',
    'unverified'
]) {
    test(`${status} never settles payment`, async () => {
        const result = await verifyReturnAttempt({
            attempt,
            claim: () => true,
            check: async () => ({ status }),
            settle: async () =>
                assert.fail('Unexpected settlement')
        });

        assert.deepEqual(result, {
            checked: true,
            settled: false
        });
    });
}

test('provider errors never trigger settlement', async () => {
    await assert.rejects(
        verifyReturnAttempt({
            attempt,
            claim: () => true,
            check: async () => {
                throw new Error('STATUS_SIGNATURE_INVALID');
            },
            settle: async () =>
                assert.fail('Unexpected settlement')
        }),
        /STATUS_SIGNATURE_INVALID/
    );
});

test('verified evidence reaches existing settlement service', async () => {
    const evidence = Object.freeze({
        invoiceNo: 'TEST_INVOICE'
    });

    const result = await verifyReturnAttempt({
        attempt,
        claim: () => true,
        check: async () => ({
            status: 'verified_success',
            evidence
        }),
        settle: async data => {
            assert.equal(data, evidence);
            return { settled: true };
        }
    });

    assert.deepEqual(result, {
        checked: true,
        settled: true
    });
});

test('unsettled evidence never reports paid', async () => {
    const result = await verifyReturnAttempt({
        attempt,
        claim: () => true,
        check: async () => ({
            status: 'verified_success',
            evidence: {}
        }),
        settle: async () => ({ settled: false })
    });

    assert.equal(result.settled, false);
});
