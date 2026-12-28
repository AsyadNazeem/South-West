'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    META_CATALOG_HEADERS,
    escapeCsvValue,
    generateMetaCatalogCsv
} = require('../services/metaCatalogCsv');

test('exports the expected Meta catalog headers', () => {
    assert.deepEqual(META_CATALOG_HEADERS, [
        'id',
        'title',
        'description',
        'availability',
        'condition',
        'price',
        'link',
        'image_link',
        'brand',
        'sale_price',
        'sale_price_effective_date',
        'item_group_id',
        'additional_image_link',
        'video[0].url'
    ]);
});

test('escapes ordinary CSV values', () => {
    assert.equal(escapeCsvValue('Samsung'), 'Samsung');
    assert.equal(escapeCsvValue(25000), '25000');
    assert.equal(escapeCsvValue(0), '0');
});

test('escapes commas', () => {
    assert.equal(
        escapeCsvValue('Samsung Monitor, 144Hz'),
        '"Samsung Monitor, 144Hz"'
    );
});

test('escapes quotation marks', () => {
    assert.equal(
        escapeCsvValue('27" Monitor'),
        '"27"" Monitor"'
    );
});

test('escapes multiline descriptions', () => {
    assert.equal(
        escapeCsvValue('First line\nSecond line'),
        '"First line\nSecond line"'
    );
});

test('handles missing optional values', () => {
    assert.equal(escapeCsvValue(null), '');
    assert.equal(escapeCsvValue(undefined), '');
    assert.equal(escapeCsvValue(''), '');
});

test('generates a valid individual product row', () => {
    const product = {
        id: 'sw-v-125',
        title: 'Samsung Monitor',
        description: 'Full HD Monitor',
        availability: 'in stock',
        condition: 'new',
        price: '25000.00 LKR',
        link: 'https://southwest.lk/product/example',
        image_link: 'https://api.southwest.lk/uploads/monitor.jpg',
        brand: 'Samsung'
    };

    const csv = generateMetaCatalogCsv([product]);

    const expectedRow = [
        'sw-v-125',
        'Samsung Monitor',
        'Full HD Monitor',
        'in stock',
        'new',
        '25000.00 LKR',
        'https://southwest.lk/product/example',
        'https://api.southwest.lk/uploads/monitor.jpg',
        'Samsung',
        '',
        '',
        '',
        '',
        ''
    ].join(',');

    assert.equal(
        csv,
        META_CATALOG_HEADERS.join(',') +
        '\r\n' + expectedRow + '\r\n'
    );
});

test('serializes an optional product video URL', () => {
    const url = 'https://cdn.example.test/items/videos/' +
        '12345678-1234-1234-1234-123456789012.webm';

    const csv = generateMetaCatalogCsv([{
        id: 'sw-v-125',
        'video[0].url': url
    }]);

    assert.ok(csv.includes(url + '\r\n'));
});

test('includes discounted prices and campaign dates', () => {
    const csv = generateMetaCatalogCsv([{
        id: 'sw-v-126',
        price: '25000.00 LKR',
        sale_price: '22500.00 LKR',
        sale_price_effective_date:
            '2026-12-20T00:00:00+05:30/2026-12-26T00:00:00+05:30'
    }]);

    assert.ok(csv.includes('25000.00 LKR'));
    assert.ok(csv.includes('22500.00 LKR'));
    assert.ok(csv.includes(
        '2026-12-20T00:00:00+05:30/2026-12-26T00:00:00+05:30'
    ));
});

test('supports out-of-stock products', () => {
    const csv = generateMetaCatalogCsv([{
        id: 'sw-v-127',
        availability: 'out of stock'
    }]);

    assert.ok(csv.includes('out of stock'));
});

test('preserves Unicode product content', () => {
    const csv = generateMetaCatalogCsv([{
        id: 'sw-v-128',
        title: 'Monitor 27 inch – ශ්‍රී ලංකා'
    }]);

    assert.ok(csv.includes('ශ්‍රී ලංකා'));
});

test('generates headers for an empty catalog', () => {
    assert.equal(
        generateMetaCatalogCsv([]),
        META_CATALOG_HEADERS.join(',') + '\r\n'
    );
});

test('rejects invalid catalog input', () => {
    for (const input of [null, undefined, {}, 'invalid']) {
        assert.throws(
            () => generateMetaCatalogCsv(input),
            TypeError
        );
    }
});

test('generates multiple product rows', () => {
    const csv = generateMetaCatalogCsv([
        { id: 'sw-v-101' },
        { id: 'sw-v-102' },
        { id: 'sw-v-103' }
    ]);

    const lines = csv.trimEnd().split('\r\n');

    assert.equal(lines.length, 4);
    assert.ok(lines[1].startsWith('sw-v-101,'));
    assert.ok(lines[2].startsWith('sw-v-102,'));
    assert.ok(lines[3].startsWith('sw-v-103,'));
});
