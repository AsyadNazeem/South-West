'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    batteryDetails,
    specialVariantGroup
} = require('../services/merchantSpecialVariants');

const {
    inferTechnicalGroup
} = require('../services/merchantVariantDimensions');

const aaa = {
    id: 4,
    item_name: 'Yesido YP98 AAA Rechargeable Battery'
};

const aa = {
    id: 5,
    item_name: 'Yesido YP88 AA Rechargeable Battery'
};

const batteries = [
    {id: 4, variant_name: 'YP98 - 1 pcs'},
    {id: 238, variant_name: 'YP98 - 4 pcs'}
];

const cases = {
    id: 292,
    item_name: 'WiWU iShield Pro Crystal Clear MagSafe Phone Case'
};

const phones = [
    {id: 391, variant_name: 'iPhone 17 Pro'},
    {id: 392, variant_name: 'iPhone 18 Pro'},
    {id: 393, variant_name: 'iPhone 17 Pro Max'},
    {id: 394, variant_name: 'iPhone 18 Pro Max'}
];

test('AAA single battery description', () => {
    const result = batteryDetails(aaa, batteries[0]);

    assert.equal(result.quantity, 1);
    assert.match(result.description, /AAA/);
    assert.match(result.description, /one battery/);
});

test('AAA manufacturer four pack', () => {
    const result = batteryDetails(aaa, batteries[1]);

    assert.equal(result.quantity, 4);
    assert.match(result.description, /manufacturer pack/);
});

test('AA description never incorrectly claims AAA', () => {
    const result = batteryDetails(aa, {
        variant_name: 'YP88 - 1 pcs'
    });

    assert.match(result.description, /\bAA\b/);
    assert.doesNotMatch(result.description, /\bAAA\b/);
});

test('unknown battery quantities rejected', () => {
    assert.equal(batteryDetails(aaa, {
        variant_name: 'YP98 - 10 pcs'
    }), null);
});

test('wrong battery model rejected', () => {
    assert.equal(batteryDetails(aaa, {
        variant_name: 'YP88 - 1 pcs'
    }), null);
});

test('changed product identity rejected', () => {
    assert.equal(batteryDetails({
        ...aaa, item_name: 'Unrelated product'
    }, batteries[0]), null);
});

test('battery grouping preserves pack quantities', () => {
    const result = inferTechnicalGroup(aaa, batteries);

    assert.equal(result.size, 2);
    assert.deepEqual(result.get('238').variantOptions, [
        {name: 'Pack quantity', value: '4'}
    ]);
});

test('WiWU phone compatibility grouping', () => {
    const result = inferTechnicalGroup(cases, phones);

    assert.equal(result.size, 4);

    assert.deepEqual(result.get('394').variantOptions, [
        {
            name: 'Compatible phone model',
            value: 'iPhone 18 Pro Max'
        }
    ]);
});

test('second WiWU product supported', () => {
    assert.equal(specialVariantGroup({
        id: 293,
        item_name: 'WiWU Hybrid Ultra Crystal Clear Phone Case'
    }, phones).size, 4);
});

test('unknown phone model rejected', () => {
    assert.equal(specialVariantGroup(cases, [
        ...phones,
        {id: 500, variant_name: 'Unknown phone'}
    ]), null);
});

test('duplicate compatibility rejected', () => {
    assert.equal(specialVariantGroup(cases, [
        ...phones,
        {id: 500, variant_name: 'IPHONE 17 PRO'}
    ]), null);
});

test('unrelated products remain unsupported', () => {
    assert.equal(specialVariantGroup({
        ...cases, id: 999
    }, phones), null);
});


test('third-party manufacturer protection', () => {
    const {isThirdPartyAppleCase} =
        require('../services/merchantSpecialVariants');

    for (let id = 200; id <= 206; id++) {
        assert.equal(isThirdPartyAppleCase({
            id,
            item_name: 'Apple iPhone Silicone Case'
        }, 'Apple'), true);
    }

    assert.equal(isThirdPartyAppleCase({
        id: 999,
        item_name: 'Apple iPhone Silicone Case'
    }, 'Apple'), false);

    assert.equal(isThirdPartyAppleCase({
        id: 200,
        item_name: 'Apple iPhone'
    }, 'Apple'), false);

    assert.equal(isThirdPartyAppleCase({
        id: 200,
        item_name: 'Apple iPhone Silicone Case'
    }, 'WiWU'), false);
});
