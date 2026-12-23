'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    inferDimensions,
    inferGroup
} = require('../services/merchantVariantDimensions');

const item = item_name => ({item_name});

const variant = (id, variant_name) => ({
    id,
    variant_name
});

test('extract explicit cable lengths', () => {
    assert.deepEqual(
        inferDimensions(
            item('ONTEN HDMI Cable'),
            variant(1, 'OTN-HD183 1.5M')
        ),
        {size: '1.5 m'}
    );

    assert.deepEqual(
        inferDimensions(
            item('R8 Ethernet Cable'),
            variant(2, 'HD12-10M')
        ),
        {size: '10 m'}
    );
});

test('do not guess lengths from model numbers', () => {
    for (const name of ['LC901C', 'HD01', 'HD10-1.5']) {
        assert.equal(
            inferDimensions(
                item('USB Cable'),
                variant(1, name)
            ),
            null
        );
    }
});

test('extract explicit mouse colours', () => {
    assert.deepEqual(
        inferDimensions(
            item('R8 Gaming Mouse'),
            variant(1, '1767 white/grey')
        ),
        {color: 'white/gray'}
    );
});

test('reject unknown colour names', () => {
    assert.equal(
        inferDimensions(
            item('Gaming Mouse'),
            variant(1, '1767 unknown')
        ),
        null
    );
});

test('accept complete unique cable group', () => {
    const group = inferGroup(
        item('HDMI Cable'),
        [
            variant(1, 'Cable 1M'),
            variant(2, 'Cable 2M')
        ]
    );

    assert.equal(group.size, 2);
    assert.deepEqual(group.get('1'), {size: '1 m'});
});

test('reject incomplete group', () => {
    assert.equal(
        inferGroup(
            item('HDMI Cable'),
            [
                variant(1, 'Cable 1M'),
                variant(2, 'HD02')
            ]
        ),
        null
    );
});

test('reject duplicate dimensions', () => {
    assert.equal(
        inferGroup(
            item('HDMI Cable'),
            [
                variant(1, 'Cable 1M'),
                variant(2, 'Cable 1.0M')
            ]
        ),
        null
    );
});

test('do not invent RAM dimensions', () => {
    assert.equal(
        inferDimensions(
            item('8GB DDR3/DDR4/DDR5 RAM'),
            variant(1, '8 26 LP KN')
        ),
        null
    );
});

test('do not confuse phone compatibility with size', () => {
    assert.equal(
        inferDimensions(
            item('iPhone Silicone Case'),
            variant(1, 'iPhone 15 Pro Black')
        ),
        null
    );
});
