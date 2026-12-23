'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    normalizeMerchantTitle: normalize
} = require('../services/merchantTitle');

const cases = [
    [
        'WIRELESS GAMING MOUSE',
        'Wireless Gaming Mouse'
    ],
    [
        'USB HDMI ADAPTER',
        'USB HDMI Adapter'
    ],
    [
        'DDR4 MEMORY 16GB',
        'DDR4 Memory 16GB'
    ],
    [
        'SSD EXTERNAL STORAGE',
        'SSD External Storage'
    ],
    [
        'LDNIO SC10610 POWER BANK',
        'LDNIO SC10610 Power Bank'
    ],
    [
        'WIWU CRYSTAL CLEAR CASE',
        'WIWU Crystal Clear Case'
    ],
    [
        'Yesido YP98 AAA BATTERY',
        'Yesido YP98 AAA Battery'
    ],
    [
        'USB-C FAST CHARGER 65W',
        'USB-C Fast Charger 65W'
    ],
    [
        'Anker Soundcore Speaker',
        'Anker Soundcore Speaker'
    ],
    [
        'R8 WHITE BLUE MOUSE',
        'R8 White Blue Mouse'
    ],
    [
        'RGB MECHANICAL KEYBOARD',
        'RGB Mechanical Keyboard'
    ],
    [
        'NVMe PCIe SSD STORAGE',
        'NVMe PCIe SSD Storage'
    ]
];

for (const [input, expected] of cases) {
    test(input, () => {
        assert.equal(normalize(input), expected);
        assert.equal(normalize(expected), expected);
    });
}

test('preserves verified manufacturer model words', () => {
    assert.equal(
        normalize('PRO GAMING MOUSE', ['PRO']),
        'PRO Gaming Mouse'
    );
});

test('preserves unknown uppercase identifiers', () => {
    assert.equal(
        normalize('XYZ ABC123 QWERTY'),
        'XYZ ABC123 QWERTY'
    );
});
