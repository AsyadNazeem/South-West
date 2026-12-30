'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const gate = require('../config/payableStagingSdkGate');

const originalGate = gate.payableStagingSdkEnabled;
const originalDirectGate = gate.payableStagingDirectApiEnabled;

let authorized = false;
let directAuthorized = false;

gate.payableStagingSdkEnabled = () => authorized;
gate.payableStagingDirectApiEnabled = () => directAuthorized;

const {
    trace
} = require('../utils/payableWebhookDiagnostics');

gate.payableStagingSdkEnabled = originalGate;
gate.payableStagingDirectApiEnabled = originalDirectGate;

function capture(callback, enabled = true) {
    const original = console.error;
    const entries = [];

    authorized = enabled;

    console.error = (...args) => {
        entries.push(args.join(' '));
    };

    try {
        callback();
        return entries;
    } finally {
        console.error = original;
        authorized = false;
    }
}

function parse(entry) {
    const prefix = '[PAYABLE_WEBHOOK_DIAG] ';

    assert.ok(entry.startsWith(prefix));

    return JSON.parse(entry.slice(prefix.length));
}

test('authorized diagnostic event is recorded', () => {
    const entries = capture(() => {
        trace('WEBHOOK_RECEIVED', {});
    });

    assert.equal(entries.length, 1);

    const entry = parse(entries[0]);

    assert.equal(entry.event, 'WEBHOOK_RECEIVED');
    assert.ok(Number.isFinite(Date.parse(entry.timestamp)));
});

test('unauthorized environment produces no logs', () => {
    const entries = capture(() => {
        trace('WEBHOOK_RECEIVED', {});
    }, false);

    assert.deepEqual(entries, []);
});

test('unknown event is rejected', () => {
    const entries = capture(() => {
        trace('UNKNOWN_EVENT', {});
    });

    assert.deepEqual(entries, []);
});

test('HTTP response status is recorded', () => {
    const entries = capture(() => {
        trace('WEBHOOK_RESPONSE', {}, 503);
    });

    assert.equal(parse(entries[0]).httpStatus, 503);
});

test('invalid status values are excluded', () => {
    const entries = capture(() => {
        for (const status of [
            99, 600, -1, 503.5, '503', null, {}
        ]) {
            trace('WEBHOOK_RESPONSE', {}, status);
        }
    });

    assert.equal(entries.length, 7);

    for (const entry of entries) {
        assert.equal(
            Object.hasOwn(parse(entry), 'httpStatus'),
            false
        );
    }
});

test('environment secrets are never included', () => {
    const entries = capture(() => {
        trace('SIGNATURE_INVALID', {
            PAYABLE_MERCHANT_TOKEN: 'PRIVATE_TOKEN_SENTINEL',
            PAYABLE_MERCHANT_KEY: 'PRIVATE_KEY_SENTINEL',
            DB_PASSWORD: 'PRIVATE_PASSWORD_SENTINEL'
        });
    });

    assert.equal(entries.length, 1);

    assert.ok(!entries[0].includes('PRIVATE_'));

    assert.deepEqual(
        Object.keys(parse(entries[0])).sort(),
        ['event', 'timestamp']
    );
});

test('logging failures never interrupt processing', () => {
    const original = console.error;
    authorized = true;

    try {
        console.error = () => {
            throw new Error('Logging unavailable');
        };

        assert.doesNotThrow(() => {
            trace('WEBHOOK_RECEIVED', {});
        });
    } finally {
        console.error = original;
        authorized = false;
    }
});

test('actual staging gate rejects incomplete environments', () => {
    for (const env of [
        {},
        { APP_ENV: 'development' },
        { APP_ENV: 'production', NODE_ENV: 'production' },
        { APP_ENV: 'staging', NODE_ENV: 'production' }
    ]) {
        assert.equal(originalGate(env), false);
    }
});

test('authorized Direct staging callbacks emit only redacted lifecycle markers', () => {
    directAuthorized = true;
    try {
        const entries = capture(() => trace('WEBHOOK_RESPONSE', {
            PAYABLE_BUSINESS_TOKEN: 'PRIVATE_SENTINEL'
        }, 200), false);
        assert.equal(entries.length, 1);
        assert.equal(parse(entries[0]).httpStatus, 200);
        assert.doesNotMatch(entries[0], /PRIVATE_SENTINEL/);
    } finally {
        directAuthorized = false;
    }
});
