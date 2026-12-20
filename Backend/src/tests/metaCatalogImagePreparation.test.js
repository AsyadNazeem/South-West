'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    collectCatalogImageSources,
    prepareMetaCatalogImages
} = require('../services/metaCatalogImagePreparation');

const BASE =
    'https://api.southwest.lk/uploads/items/images/';

const first = BASE + 'first.webp';
const second = BASE + 'second.webp';
const third = BASE + 'third.webp';

function validRow(id = 1, overrides = {}) {
    return {
        id: `sw-v-${id}`,
        reasons: [],
        product: {
            id: `sw-v-${id}`,
            image_link: first,
            additional_image_link: second,
            ...overrides
        }
    };
}

function preparedResult(
    character = 'a',
    created = true,
    bytes = 1000
) {
    return {
        relative:
            'meta-catalog/images/' +
            character.repeat(64) + '.jpg',
        created,
        bytes
    };
}

test('collects primary and additional image sources', () => {
    const result = collectCatalogImageSources([
        validRow()
    ]);

    assert.equal(result.productVariants, 1);
    assert.equal(result.references, 2);
    assert.deepEqual(result.urls, [first, second]);
});

test('deduplicates source URLs across products', () => {
    const result = collectCatalogImageSources([
        validRow(1),
        validRow(2),
        validRow(3)
    ]);

    assert.equal(result.productVariants, 3);
    assert.equal(result.references, 6);
    assert.equal(result.urls.length, 2);
});

test('supports products without additional images', () => {
    const result = collectCatalogImageSources([
        validRow(1, {
            additional_image_link: ''
        })
    ]);

    assert.deepEqual(result.urls, [first]);
    assert.equal(result.references, 1);
});

test('ignores inactive catalog products', () => {
    const result = collectCatalogImageSources([
        validRow(),
        {
            id: 'sw-v-2',
            reasons: ['INACTIVE_PRODUCT'],
            product: null
        }
    ]);

    assert.equal(result.productVariants, 1);
    assert.equal(result.references, 2);
});

test('rejects an empty catalog', () => {
    assert.throws(() =>
        collectCatalogImageSources([])
    );
});

test('rejects missing primary image sources', () => {
    assert.throws(() =>
        collectCatalogImageSources([
            validRow(1, { image_link: '' })
        ]),
        /Missing catalog image source/
    );
});

test('rejects malformed additional image sources', () => {
    assert.throws(() =>
        collectCatalogImageSources([
            validRow(1, {
                additional_image_link: `${second},`
            })
        ]),
        /Missing catalog image source/
    );
});

test('prepares each unique source only once', async () => {
    const calls = [];

    const result = await prepareMetaCatalogImages(
        [validRow(1), validRow(2)],
        {
            prepareImage: async url => {
                calls.push(url);
                return preparedResult(
                    url === first ? 'a' : 'b'
                );
            }
        }
    );

    assert.deepEqual(calls, [first, second]);
    assert.equal(result.processed, 2);
    assert.equal(result.created, 2);
    assert.equal(result.success, true);
});

test('reports created and reused images separately', async () => {
    const result = await prepareMetaCatalogImages(
        [validRow()],
        {
            prepareImage: async url =>
                preparedResult(
                    url === first ? 'a' : 'b',
                    url === first
                )
        }
    );

    assert.equal(result.created, 1);
    assert.equal(result.reused, 1);
    assert.equal(result.failed, 0);
});

test('deduplicates identical prepared output files', async () => {
    const result = await prepareMetaCatalogImages(
        [validRow()],
        {
            prepareImage: async url =>
                preparedResult(
                    'a',
                    url === first,
                    1500
                )
        }
    );

    assert.equal(result.uniqueSources, 2);
    assert.equal(result.uniqueOutputs, 1);
    assert.equal(result.outputBytes, 1500);
});

test('continues preparation after an individual failure', async () => {
    const calls = [];

    const result = await prepareMetaCatalogImages(
        [validRow(1, {
            additional_image_link:
                `${second},${third}`
        })],
        {
            prepareImage: async url => {
                calls.push(url);

                if (url === second) {
                    throw new Error('Missing image');
                }

                return preparedResult(
                    url === first ? 'a' : 'c'
                );
            }
        }
    );

    assert.deepEqual(
        calls,
        [first, second, third]
    );

    assert.equal(result.processed, 3);
    assert.equal(result.created, 2);
    assert.equal(result.failed, 1);
    assert.equal(result.success, false);

    assert.deepEqual(result.failures, [{
        source: second,
        error: 'Missing image'
    }]);
});

test('reports failure when all images fail', async () => {
    const result = await prepareMetaCatalogImages(
        [validRow()],
        {
            prepareImage: async () => {
                throw new Error('Image unavailable');
            }
        }
    );

    assert.equal(result.success, false);
    assert.equal(result.failed, 2);
    assert.equal(result.uniqueOutputs, 0);
    assert.equal(result.outputBytes, 0);
});

test('reports progress for each processed source', async () => {
    const progress = [];

    await prepareMetaCatalogImages(
        [validRow()],
        {
            prepareImage: async () =>
                preparedResult(),
            onProgress: value =>
                progress.push(value)
        }
    );

    assert.equal(progress.length, 2);
    assert.equal(progress[0].processed, 1);
    assert.equal(progress[1].processed, 2);
    assert.equal(progress[1].total, 2);
});

test('rejects invalid preparation results', async () => {
    const result = await prepareMetaCatalogImages(
        [validRow()],
        {
            prepareImage: async () => ({
                relative: '../unexpected.jpg',
                created: true,
                bytes: 100
            })
        }
    );

    assert.equal(result.success, false);
    assert.equal(result.failed, 2);
});

test('does not prepare images from an invalid catalog', async () => {
    let calls = 0;

    await assert.rejects(
        prepareMetaCatalogImages([], {
            prepareImage: async () => {
                calls++;
                return preparedResult();
            }
        })
    );

    assert.equal(calls, 0);
});

test('processes images sequentially', async () => {
    let active = 0;
    let maximum = 0;

    const result = await prepareMetaCatalogImages(
        [validRow()],
        {
            prepareImage: async () => {
                active++;
                maximum = Math.max(maximum, active);

                await new Promise(resolve =>
                    setTimeout(resolve, 10)
                );

                active--;

                return preparedResult();
            }
        }
    );

    assert.equal(result.success, true);
    assert.equal(maximum, 1);
});
