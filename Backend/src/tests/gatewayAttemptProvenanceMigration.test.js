'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const migration = require('../migrations/20261211120000-add-gateway-attempt-provenance');

test('provenance migration adds an unknown default for historical attempts', async () => {
    let added;
    await migration.up({
        describeTable: async () => ({}),
        addColumn: async (...args) => { added = args; }
    });
    assert.equal(added[0], 'gateway_payment_attempts');
    assert.equal(added[1], 'provenance');
    assert.equal(added[2].defaultValue, 'legacy_unknown');
    assert.equal(added[2].allowNull, false);
});

test('provenance migration refuses rollback when classifications exist', async () => {
    let removed = false;
    const qi = {
        describeTable: async () => ({ provenance: {} }),
        sequelize: { query: async () => [[{ count: 1 }]] },
        removeColumn: async () => { removed = true; }
    };
    await assert.rejects(migration.down(qi), /Preserve payment attempt provenance/);
    assert.equal(removed, false);
});
