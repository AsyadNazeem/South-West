'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    getManagedR2Key,
    isManagedR2ImageUrl,
} = require('../utils/managedR2Image');

const base =
    'https://southwest-cdn.southwestcomputersystem.workers.dev';

const uuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const key = `items/images/${uuid}.webp`;

process.env.R2_PUBLIC_BASE_URL = base;
process.env.CATALOGUE_STORAGE_DRIVER = 'local';

test('recognizes managed R2 product images', () => {
    assert.equal(
        getManagedR2Key(`${base}/${key}`),
        key
    );
});

test('recognizes supported responsive variants', () => {
    for (const width of [320, 640, 1200]) {
        const variant = `items/images/${uuid}-${width}.webp`;

        assert.equal(
            getManagedR2Key(`${base}/${variant}`),
            variant
        );
    }
});

test('rejects unrelated external URLs', () => {
    assert.equal(
        isManagedR2ImageUrl(`https://example.com/${key}`),
        false
    );
});

test('rejects misleading CDN hostnames', () => {
    assert.equal(
        isManagedR2ImageUrl(`${base}.example.com/${key}`),
        false
    );
});

test('rejects local paths as R2 URLs', () => {
    assert.equal(getManagedR2Key(key), null);
    assert.equal(getManagedR2Key(`/uploads/${key}`), null);
});

test('rejects unsupported object paths', () => {
    for (const value of [
        `${base}/warranty/images/${uuid}.webp`,
        `${base}/items/images/${uuid}.jpg`,
        `${base}/items/images/${uuid}-999.webp`,
        `${base}/items/images/invalid.webp`,
    ]) {
        assert.equal(getManagedR2Key(value), null);
    }
});

test('rejects unsafe URL variations', () => {
    for (const value of [
        `${base}/${key}?test=1`,
        `${base}/${key}#fragment`,
        `${base}/../${key}`,
        `${base}/%69tems/images/${uuid}.webp`,
        `${base.replace('https:', 'http:')}/${key}`,
    ]) {
        assert.equal(getManagedR2Key(value), null);
    }
});

test('recognizes existing R2 URLs in local storage mode', () => {
    assert.equal(
        process.env.CATALOGUE_STORAGE_DRIVER,
        'local'
    );

    assert.equal(
        isManagedR2ImageUrl(`${base}/${key}`),
        true
    );
});

test('rejects URLs when CDN configuration is missing', () => {
    delete process.env.R2_PUBLIC_BASE_URL;

    try {
        assert.equal(getManagedR2Key(`${base}/${key}`), null);
    } finally {
        process.env.R2_PUBLIC_BASE_URL = base;
    }
});
