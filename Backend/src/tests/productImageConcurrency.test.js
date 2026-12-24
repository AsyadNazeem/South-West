'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function setup(images) {
    let active = 0;
    let peak = 0;
    let queries = 0;
    const calls = new Map();
    const invalid = new Set(['invalid.webp']);

    const utility = proxyquire('../utils/productStockHistory', {
        '../models': {
            InventoryStock: {},
            InventoryStockMovement: {},
            ItemImage: {
                async findAll() {
                    queries++;
                    return images;
                }
            }
        },
        './fileStorage': {
            async isValidUploadedImagePath(path) {
                calls.set(path, (calls.get(path) || 0) + 1);
                active++;
                peak = Math.max(peak, active);

                try {
                    await new Promise(resolve => setImmediate(resolve));
                    return !invalid.has(path);
                } finally {
                    active--;
                }
            }
        }
    });

    return {
        utility,
        calls,
        invalid,
        peak: () => peak,
        queries: () => queries
    };
}

test('catalogue image validation never exceeds four concurrent tasks', async () => {
    const images = Array.from({ length: 40 }, (_, i) => ({
        item_id: i + 1,
        file_path: `image-${i}.webp`
    }));

    const fixture = setup(images);
    const result = await fixture.utility.getAllProductsWithValidImages();

    assert.equal(result.size, 40);
    assert.equal(fixture.peak(), 4);
    assert.equal(fixture.calls.size, 40);
    assert.equal(fixture.queries(), 1);
});

test('shared paths are validated once and retain all valid products', async () => {
    const fixture = setup([
        { item_id: 1, file_path: 'shared.webp' },
        { item_id: 2, file_path: 'shared.webp' },
        { item_id: 3, file_path: 'invalid.webp' },
        { item_id: 4, file_path: 'invalid.webp' },
        { item_id: 4, file_path: 'valid.webp' }
    ]);

    const result = await fixture.utility.getProductsWithValidImages(
        [1, 2, 3, 4]
    );

    assert.deepEqual([...result].sort(), ['1', '2', '4']);
    assert.equal(fixture.calls.get('shared.webp'), 1);
    assert.equal(fixture.calls.get('invalid.webp'), 1);
    assert.equal(fixture.calls.get('valid.webp'), 1);
});

test('image validation results are not cached across requests', async () => {
    const fixture = setup([
        { item_id: 1, file_path: 'image.webp' }
    ]);

    const first = await fixture.utility.getAllProductsWithValidImages();
    assert.equal(first.has('1'), true);

    fixture.invalid.add('image.webp');

    const second = await fixture.utility.getAllProductsWithValidImages();
    assert.equal(second.has('1'), false);
    assert.equal(fixture.calls.get('image.webp'), 2);
});

test('empty product scope avoids database and filesystem operations', async () => {
    const fixture = setup([]);

    const result = await fixture.utility.getProductsWithValidImages([]);

    assert.equal(result.size, 0);
    assert.equal(fixture.calls.size, 0);
    assert.equal(fixture.queries(), 0);
});

test('empty catalogue performs no image validation', async () => {
    const fixture = setup([]);

    const result = await fixture.utility.getAllProductsWithValidImages();

    assert.equal(result.size, 0);
    assert.equal(fixture.calls.size, 0);
    assert.equal(fixture.queries(), 1);
});
