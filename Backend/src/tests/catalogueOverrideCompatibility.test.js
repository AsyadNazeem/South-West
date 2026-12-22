'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const base =
    'https://southwest-cdn.southwestcomputersystem.workers.dev';

process.env.R2_PUBLIC_BASE_URL = base;

const filename = path.resolve(
    __dirname,
    '../services/metaCatalogMediaFeed.js'
);

const source = fs.readFileSync(filename, 'utf8');

const start = source.indexOf(
    'function catalogueImageIdentity(value)'
);

const end = source.indexOf(
    'async function generateCandidate('
);

assert.ok(start >= 0 && end > start);

const managed = require('../utils/managedR2Image');

const loadHelpers = new Function(
    'require',
    'sameMapping',
    source.slice(start, end) +
    '\nreturn {sameCatalogueImageMapping};'
);

const {sameCatalogueImageMapping} = loadHelpers(
    () => managed,
    (left, right) =>
        left.image_link === right.image_link &&
        left.additional_image_link === right.additional_image_link
);

const keyA =
    `meta-catalog/images/${'a'.repeat(64)}.jpg`;

const keyB =
    `meta-catalog/images/${'b'.repeat(64)}.jpg`;

const local = key =>
    `https://api.southwest.lk/uploads/${key}`;

const cdn = key => `${base}/${key}`;

const mapping = (primary, additional = '') => ({
    image_link: primary,
    additional_image_link: additional
});

test('same JPEG on different storage hosts is unchanged', () => {
    assert.equal(
        sameCatalogueImageMapping(
            mapping(local(keyA)),
            mapping(cdn(keyA))
        ),
        true
    );
});

test('changed JPEG content remains detectable', () => {
    assert.equal(
        sameCatalogueImageMapping(
            mapping(local(keyA)),
            mapping(cdn(keyB))
        ),
        false
    );
});

test('additional JPEG identities survive CDN migration', () => {
    assert.equal(
        sameCatalogueImageMapping(
            mapping(local(keyA), local(keyB)),
            mapping(cdn(keyA), cdn(keyB))
        ),
        true
    );
});

test('unauthorized host cannot impersonate a JPEG', () => {
    assert.equal(
        sameCatalogueImageMapping(
            mapping(local(keyA)),
            mapping(`https://example.com/${keyA}`)
        ),
        false
    );
});

test('intentional blank additional images remain unchanged', () => {
    assert.equal(
        sameCatalogueImageMapping(
            mapping(local(keyA), ''),
            mapping(cdn(keyA), '')
        ),
        true
    );
});

test('CDN URLs with query parameters are not equivalent', () => {
    assert.equal(
        sameCatalogueImageMapping(
            mapping(local(keyA)),
            mapping(`${cdn(keyA)}?modified=1`)
        ),
        false
    );
});

test('existing external override URLs retain exact identity', () => {
    const image =
        'https://media.southwest.lk/images/pilot.jpg';

    assert.equal(
        sameCatalogueImageMapping(
            mapping(image),
            mapping(image)
        ),
        true
    );
});
