'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    mapMetaCatalogImages
} = require('../services/metaCatalogImageMapping');

const base =
    'https://southwest-cdn.southwestcomputersystem.workers.dev';

process.env.R2_PUBLIC_BASE_URL = base;

const key =
    `meta-catalog/images/${'a'.repeat(64)}.jpg`;

const cdnUrl = `${base}/${key}`;

const localUrl =
    `https://api.southwest.lk/uploads/${key}`;

const product = {
    id: 'sw-v-1',
    title: 'Test Product',
    price: '5000.00 LKR',
    availability: 'in stock',
    image_link: 'source-image',
    additional_image_link: ''
};

test('maps catalogue images to trusted Cloudflare URLs', async () => {
    const [result] = await mapMetaCatalogImages(
        [product],
        {
            resolveImage: async () => ({
                url: cdnUrl
            })
        }
    );

    assert.equal(result.image_link, cdnUrl);
    assert.equal(result.id, product.id);
    assert.equal(result.price, product.price);
    assert.equal(result.availability, product.availability);
});

test('preserves existing local catalogue URLs', async () => {
    const [result] = await mapMetaCatalogImages(
        [product],
        {
            resolveImage: async () => ({
                url: localUrl
            })
        }
    );

    assert.equal(result.image_link, localUrl);
});

test('rejects untrusted external catalogue URLs', async () => {
    await assert.rejects(
        mapMetaCatalogImages(
            [product],
            {
                resolveImage: async () => ({
                    url: `https://example.com/${key}`
                })
            }
        ),
        /Invalid prepared Meta image URL/
    );
});

test('rejects malformed Cloudflare image paths', async () => {
    await assert.rejects(
        mapMetaCatalogImages(
            [product],
            {
                resolveImage: async () => ({
                    url: `${base}/private/image.jpg`
                })
            }
        ),
        /Invalid prepared Meta image URL/
    );
});

test('does not modify original catalogue records', async () => {
    await mapMetaCatalogImages(
        [product],
        {
            resolveImage: async () => ({
                url: cdnUrl
            })
        }
    );

    assert.equal(
        product.image_link,
        'source-image'
    );
});
