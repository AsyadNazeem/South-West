'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const migration = require('../migrations/20261211130000-create-gateway-recovery-audit');

test('recovery audit migration stores scoped attempts without payment payloads', async () => {
    let sql = '';
    await migration.up({ sequelize: { async query(value) { sql = value; } } });
    assert.match(sql, /gateway_payment_recovery_audit/);
    assert.match(sql, /FOREIGN KEY \(provider, environment, event_digest\)/);
    assert.match(sql, /processing.*settled.*needs_reconciliation.*failed/s);
    assert.match(sql, /ix_gateway_recovery_rate_limit/);
    assert.doesNotMatch(sql, /signed_check_value|signed_merchant_key|raw_payload|amount DECIMAL/i);
});

test('recovery audit rollback preserves historical administrative actions', async () => {
    let dropped = false;
    const qi = { sequelize: { async query() { return [[{ count: 1 }]]; } } };
    await assert.rejects(migration.down(qi), /Preserve gateway recovery audit/);
    assert.equal(dropped, false);
});
