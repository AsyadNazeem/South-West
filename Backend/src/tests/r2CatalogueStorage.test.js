'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const r2 = require('../services/r2StorageService');

const {
    getManagedR2Key,
    isManagedCatalogueImageUrl
} = require('../utils/managedR2Image');

const base =
    'https://southwest-cdn.southwestcomputersystem.workers.dev';

const hash = 'a'.repeat(64);
const key = `meta-catalog/images/${hash}.jpg`;
const url = `${base}/${key}`;

process.env.R2_PUBLIC_BASE_URL = base;
process.env.CATALOGUE_STORAGE_DRIVER = 'local';

test('accepts catalogue JPEG object keys', () => {
    assert.equal(r2.validateKey(key), key);
});

test('recognizes managed catalogue JPEG URLs', () => {
    assert.equal(getManagedR2Key(url), key);
    assert.equal(isManagedCatalogueImageUrl(url), true);
});

test('rejects invalid catalogue filenames', () => {
    for (const value of [
        'meta-catalog/images/product.jpg',
        'meta-catalog/images/123.jpg',
        `meta-catalog/images/${hash}.png`,
        `meta-catalog/images/${hash}.webp`,
        `meta-catalog/images/${hash}.jpeg`
    ]) {
        assert.throws(() => r2.validateKey(value));
    }
});

test('rejects catalogue path traversal', () => {
    assert.throws(() => r2.validateKey(
        `meta-catalog/images/../${hash}.jpg`
    ));
});

test('rejects external catalogue image URLs', () => {
    assert.equal(
        isManagedCatalogueImageUrl(
            `https://example.com/${key}`
        ),
        false
    );
});

test('rejects catalogue URLs with query parameters', () => {
    assert.equal(
        isManagedCatalogueImageUrl(`${url}?v=1`),
        false
    );
});

test('rejects catalogue URLs with fragments', () => {
    assert.equal(
        isManagedCatalogueImageUrl(`${url}#image`),
        false
    );
});

test('rejects misleading CDN hostnames', () => {
    assert.equal(
        isManagedCatalogueImageUrl(
            `https://southwest-cdn.southwestcomputersystem.workers.dev.example.com/${key}`
        ),
        false
    );
});

test('distinguishes catalogue JPEGs from product WebPs', () => {
    const productKey =
        'items/images/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';

    assert.equal(
        r2.validateKey(productKey),
        productKey
    );

    assert.equal(
        isManagedCatalogueImageUrl(
            `${base}/${productKey}`
        ),
        false
    );
});

test('recognizes catalogue URLs in local storage mode', () => {
    assert.equal(r2.isR2Enabled(), false);
    assert.equal(isManagedCatalogueImageUrl(url), true);
});
