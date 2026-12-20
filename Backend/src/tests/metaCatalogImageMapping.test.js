'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    mapMetaCatalogImages
} = require('../services/metaCatalogImageMapping');

const SOURCE =
    'https://api.southwest.lk/uploads/items/images/';

const OUTPUT =
    'https://api.southwest.lk/uploads/meta-catalog/images/';

const first = SOURCE + 'first.webp';
const second = SOURCE + 'second.webp';
const third = SOURCE + 'third.webp';

const jpegA = OUTPUT + 'a'.repeat(64) + '.jpg';
const jpegB = OUTPUT + 'b'.repeat(64) + '.jpg';

function createProduct(overrides = {}) {
    return {
        id: 'sw-v-1',
        title: 'Test Product',
        description: 'Test description',
        price: '1000.00 LKR',
        availability: 'in stock',
        image_link: first,
        additional_image_link: second,
        ...overrides
    };
}

async function resolveImage(source) {
    const images = {
        [first]: jpegA,
        [second]: jpegB,
        [third]: jpegA
    };

    if (!images[source]) {
        throw new Error('Prepared image unavailable');
    }

    return { url: images[source] };
}

test('maps primary and additional images to JPEG URLs', async () => {
    const [product] = await mapMetaCatalogImages(
        [createProduct()],
        { resolveImage }
    );

    assert.equal(product.image_link, jpegA);
    assert.equal(product.additional_image_link, jpegB);
});

test('preserves all non-image product fields', async () => {
    const original = createProduct({
        sale_price: '900.00 LKR',
        item_group_id: 'test-group'
    });

    const [mapped] = await mapMetaCatalogImages(
        [original],
        { resolveImage }
    );

    assert.deepEqual(mapped, {
        ...original,
        image_link: jpegA,
        additional_image_link: jpegB
    });
});

test('does not mutate original catalog products', async () => {
    const original = Object.freeze(createProduct());

    const [mapped] = await mapMetaCatalogImages(
        [original],
        { resolveImage }
    );

    assert.notEqual(mapped, original);
    assert.equal(original.image_link, first);
    assert.equal(original.additional_image_link, second);
});

test('resolves each unique source only once', async () => {
    const calls = new Map();

    const resolver = async source => {
        calls.set(source, (calls.get(source) || 0) + 1);
        return resolveImage(source);
    };

    await mapMetaCatalogImages(
        [
            createProduct(),
            createProduct({ id: 'sw-v-2' }),
            createProduct({ id: 'sw-v-3' })
        ],
        { resolveImage: resolver }
    );

    assert.equal(calls.get(first), 1);
    assert.equal(calls.get(second), 1);
    assert.equal(calls.size, 2);
});

test('removes duplicate additional JPEG URLs', async () => {
    const [mapped] = await mapMetaCatalogImages(
        [
            createProduct({
                additional_image_link:
                    `${second},${second},${third}`
            })
        ],
        { resolveImage }
    );

    assert.equal(mapped.additional_image_link, jpegB);
});

test('removes additional images matching the primary JPEG', async () => {
    const [mapped] = await mapMetaCatalogImages(
        [
            createProduct({
                additional_image_link: third
            })
        ],
        { resolveImage }
    );

    assert.equal(mapped.image_link, jpegA);
    assert.equal(mapped.additional_image_link, '');
});

test('supports products without additional images', async () => {
    const [mapped] = await mapMetaCatalogImages(
        [
            createProduct({
                additional_image_link: ''
            })
        ],
        { resolveImage }
    );

    assert.equal(mapped.image_link, jpegA);
    assert.equal(mapped.additional_image_link, '');
});

test('rejects a missing primary image', async () => {
    await assert.rejects(
        mapMetaCatalogImages(
            [createProduct({ image_link: '' })],
            { resolveImage }
        )
    );
});

test('rejects an unavailable prepared image', async () => {
    await assert.rejects(
        mapMetaCatalogImages(
            [
                createProduct({
                    additional_image_link:
                        SOURCE + 'missing.webp'
                })
            ],
            { resolveImage }
        )
    );
});

test('rejects unexpected resolver output URLs', async () => {
    await assert.rejects(
        mapMetaCatalogImages(
            [createProduct()],
            {
                resolveImage: async () => ({
                    url: first
                })
            }
        )
    );
});

test('rejects invalid catalog input', async () => {
    await assert.rejects(
        mapMetaCatalogImages(null),
        TypeError
    );
});

test('supports an empty product array', async () => {
    assert.deepEqual(
        await mapMetaCatalogImages(
            [],
            { resolveImage }
        ),
        []
    );
});
