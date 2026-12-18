'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { canFulfilComboCart } = require('../services/comboCartAvailability');
const { configurationKey } = require('../services/comboCart');

const stock = (location_id, quantities) =>
    Object.entries(quantities).map(([eligible_id, available_quantity]) => ({ location_id, eligible_id, available_quantity }));

test('canonical identity depends on the offer and IDs, independent of input order', () => {
    const first = { component_id: '1', variant_id: '10' };
    const second = { component_id: '2', variant_id: '20' };
    assert.equal(configurationKey(5, [first, second]), configurationKey('5', [second, first]));
    assert.notEqual(configurationKey(6, [first, second]), configurationKey(5, [first, second]));
    assert.notEqual(configurationKey(5, [first, { ...second, variant_id: '21' }]), configurationKey(5, [first, second]));
});

test('aggregate cart solver can relocate a flexible configuration to fulfil another line', () => {
    const supply = [...stock('a', { 1: 1, 2: 1, 3: 1 }),
        ...stock('b', { 1: 1, 2: 1, 4: 1 }),
        ...stock('c', { 1: 1, 3: 1, 4: 1 })];
    assert.equal(canFulfilComboCart(supply, [
        { eligibleIds: ['1', '2'], quantity: 1 },
        { eligibleIds: ['1', '3'], quantity: 1 },
        { eligibleIds: ['1', '4'], quantity: 1 }
    ]), true);
    assert.equal(canFulfilComboCart(supply, [
        { eligibleIds: ['1', '2'], quantity: 2 },
        { eligibleIds: ['1', '3'], quantity: 2 }
    ]), false);
});

test('cart demand never combines partial products from different locations', () => {
    assert.equal(canFulfilComboCart([...stock('a', { 1: 1 }), ...stock('b', { 2: 1 })], [
        { eligibleIds: ['1', '2'], quantity: 1 }
    ]), false);
});
