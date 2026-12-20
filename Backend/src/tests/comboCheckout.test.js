'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { allocateComponentCents, comboQuoteSummary, sourceComboStock } = require('../services/comboCheckout');
const { parsePackagingWeight } = require('../services/comboCheckoutWeight');

test('proportional allocations distribute cents deterministically per purchased unit', () => {
    assert.deepEqual(allocateComponentCents(600000n, [200000n, 500000n]), [171429n, 428571n]);
    assert.deepEqual(allocateComponentCents(8n, [1n, 1n, 1n, 1n, 1n]), [2n, 2n, 2n, 1n, 1n]);
    assert.throws(() => allocateComponentCents(600n, [0n, 100n]), { code: 'COMBO_REFERENCE_PRICE_REQUIRED' });
});

test('packaging uses precise weight units and permits zero', () => {
    assert.equal(parsePackagingWeight('250.125', 'g').milligrams, 250125);
    assert.equal(parsePackagingWeight('0.125', 'kg').milligrams, 125000);
    assert.equal(parsePackagingWeight('0.000', 'kg').milligrams, 0);
    assert.equal(parsePackagingWeight('-1', 'g'), null);
    assert.equal(parsePackagingWeight('1.0001', 'kg'), null);
});

test('checkout chooses the lowest eligible location that fulfils aggregate combo demand', () => {
    const groups = [
        { quantity: 1, components: [{ eligible_id: 'a' }, { eligible_id: 'b' }] },
        { quantity: 2, components: [{ eligible_id: 'a' }, { eligible_id: 'c' }] }
    ];
    const supply = ['10', '2'].flatMap(location_id => ['a', 'b', 'c'].map(eligible_id =>
        ({ location_id, eligible_id, available_quantity: eligible_id === 'a' ? 3 : 2 })));
    assert.equal(sourceComboStock(groups, supply).get('b').location_id, '2');
    supply[3].available_quantity = 1;
    assert.equal(sourceComboStock(groups, supply).get('b').location_id, '10');
    supply[0].available_quantity = 2;
    assert.throws(() => sourceComboStock(groups, supply), { code: 'COMBO_STOCK_UNAVAILABLE' });
});


test('checkout rejects configurations that can each be sourced only at different locations', () => {
    const groups = [
        { quantity: 1, components: [{ eligible_id: 'a' }, { eligible_id: 'b' }] },
        { quantity: 1, components: [{ eligible_id: 'c' }, { eligible_id: 'd' }] }
    ];
    const supply = [
        ...['a', 'b'].map(eligible_id => ({ eligible_id, location_id: '1', available_quantity: 2 })),
        ...['c', 'd'].map(eligible_id => ({ eligible_id, location_id: '2', available_quantity: 2 }))
    ];
    for (const group of groups) assert.ok(sourceComboStock([group], supply).size);
    assert.throws(() => sourceComboStock(groups, supply), { code: 'COMBO_STOCK_UNAVAILABLE' });
});

test('combo quote includes the public offer reference without exposing internal inventory IDs', () => {
    const quote = comboQuoteSummary({ subtotal: '250.00', groups: [{
        combo_id: '128',
        sku: 'DESK-KIT',
        key: 'cart-line',
        name: 'Desk kit',
        quantity: 2,
        unit_price: '125.00',
        line_total: '250.00',
        components: [{ variant_id: '42', name: 'Desk', variant_name: 'White', attributes: [] }]
    }] });

    assert.equal(quote.combo_lines[0].reference, 'DESK-KIT');
    assert.equal(quote.combo_lines[0].unit_price, '125.00');
    assert.equal(quote.combo_lines[0].quantity, 2);
    assert.equal(quote.combo_lines[0].combo_id, undefined);
    assert.equal(quote.combo_lines[0].components[0].variant_id, undefined);
});
