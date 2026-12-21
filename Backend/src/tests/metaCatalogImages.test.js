'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const {
    resolveRelativeImagePath,
    resolvePreparedMetaCatalogImage,
    prepareMetaCatalogImage
} = require('../services/metaCatalogImages');

const BASE =
    'https://api.southwest.lk/uploads/items/images/';

async function withFixture(callback) {
    const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'southwest-meta-images-')
    );

    const directory = path.join(root, 'items/images');

    try {
        await fs.mkdir(directory, { recursive: true });

        await callback(root, directory);

    } finally {
        await fs.rm(root, {
            recursive: true,
            force: true
        });
    }
}

async function createImage(
    directory,
    filename,
    width = 1500,
    height = 1500,
    transparent = false
) {
    const absolute = path.join(directory, filename);

    await sharp({
        create: {
            width,
            height,
            channels: transparent ? 4 : 3,
            background: transparent
                ? { r: 0, g: 0, b: 0, alpha: 0 }
                : '#2475c5'
        }
    }).webp().toFile(absolute);

    return absolute;
}

test('resolves valid product image URLs', () => {
    assert.equal(
        resolveRelativeImagePath(BASE + 'product.webp'),
        'items/images/product.webp'
    );
});

test('rejects external and unsafe image URLs', () => {
    for (const value of [
        'https://example.com/product.webp',
        BASE + '../private.webp',
        BASE + '%2e%2e%2fprivate.webp',
        BASE + 'product.svg',
        BASE + 'product.webp?unsafe=1',
        BASE + 'product.webp#fragment'
    ]) {
        assert.throws(() =>
            resolveRelativeImagePath(value)
        );
    }
});

test('converts WebP to a 1024px JPEG', async () => {
    await withFixture(async (root, directory) => {
        const original = await createImage(
            directory, 'product.webp'
        );

        const before = await fs.readFile(original);

        const result = await prepareMetaCatalogImage(
            BASE + 'product.webp',
            { uploadRoot: root }
        );

        const metadata = await sharp(
            path.join(root, result.relative)
        ).metadata();

        assert.equal(result.created, true);
        assert.equal(metadata.format, 'jpeg');
        assert.equal(metadata.width, 1024);
        assert.equal(metadata.height, 1024);
        assert.deepEqual(await fs.readFile(original), before);

        assert.match(
            result.url,
            /\/uploads\/meta-catalog\/images\/[a-f0-9]{64}\.jpg$/
        );
    });
});

test('reuses previously generated JPEG images', async () => {
    await withFixture(async (root, directory) => {
        await createImage(directory, 'product.webp');

        const first = await prepareMetaCatalogImage(
            BASE + 'product.webp', { uploadRoot: root }
        );

        const second = await prepareMetaCatalogImage(
            BASE + 'product.webp', { uploadRoot: root }
        );

        assert.equal(first.created, true);
        assert.equal(second.created, false);
        assert.equal(first.url, second.url);
    });
});

test('does not enlarge small images', async () => {
    await withFixture(async (root, directory) => {
        await createImage(
            directory, 'small.webp', 320, 240
        );

        const result = await prepareMetaCatalogImage(
            BASE + 'small.webp', { uploadRoot: root }
        );

        const metadata = await sharp(
            path.join(root, result.relative)
        ).metadata();

        assert.equal(metadata.width, 320);
        assert.equal(metadata.height, 240);
    });
});

test('preserves non-square image aspect ratios', async () => {
    await withFixture(async (root, directory) => {
        await createImage(
            directory, 'wide.webp', 1600, 800
        );

        const result = await prepareMetaCatalogImage(
            BASE + 'wide.webp', { uploadRoot: root }
        );

        const metadata = await sharp(
            path.join(root, result.relative)
        ).metadata();

        assert.equal(metadata.width, 1024);
        assert.equal(metadata.height, 512);
    });
});

test('flattens transparent images onto white', async () => {
    await withFixture(async (root, directory) => {
        await createImage(
            directory, 'alpha.webp', 500, 500, true
        );

        const result = await prepareMetaCatalogImage(
            BASE + 'alpha.webp', { uploadRoot: root }
        );

        const output = sharp(
            path.join(root, result.relative)
        );

        const metadata = await output.metadata();

        assert.equal(metadata.hasAlpha, false);

        const pixels = await output.raw().toBuffer();

        assert.ok(pixels[0] >= 250);
        assert.ok(pixels[1] >= 250);
        assert.ok(pixels[2] >= 250);
    });
});

test('rejects missing source images', async () => {
    await withFixture(async root => {
        await assert.rejects(
            prepareMetaCatalogImage(
                BASE + 'missing.webp',
                { uploadRoot: root }
            )
        );
    });
});

test('rejects corrupted source images', async () => {
    await withFixture(async (root, directory) => {
        await fs.writeFile(
            path.join(directory, 'invalid.webp'),
            'invalid image data'
        );

        await assert.rejects(
            prepareMetaCatalogImage(
                BASE + 'invalid.webp',
                { uploadRoot: root }
            )
        );
    });
});

test('identical source images reuse the same JPEG', async () => {
    await withFixture(async (root, directory) => {
        const original = await createImage(
            directory, 'first.webp'
        );

        await fs.copyFile(
            original,
            path.join(directory, 'second.webp')
        );

        const first = await prepareMetaCatalogImage(
            BASE + 'first.webp', { uploadRoot: root }
        );

        const second = await prepareMetaCatalogImage(
            BASE + 'second.webp', { uploadRoot: root }
        );

        assert.equal(first.url, second.url);
        assert.equal(second.created, false);
    });
});

test('concurrent conversions publish only one JPEG', async () => {
    await withFixture(async (root, directory) => {
        await createImage(directory, 'product.webp');

        const results = await Promise.all(
            Array.from({ length: 3 }, () =>
                prepareMetaCatalogImage(
                    BASE + 'product.webp',
                    { uploadRoot: root }
                )
            )
        );

        assert.equal(
            new Set(results.map(result => result.url)).size,
            1
        );

        assert.equal(
            results.filter(result => result.created).length,
            1
        );

        const files = await fs.readdir(
            path.join(root, 'meta-catalog/images')
        );

        assert.equal(files.length, 1);
        assert.match(files[0], /\.jpg$/);
    });
});

test('changed image content receives a new URL', async () => {
    await withFixture(async (root, directory) => {
        await createImage(directory, 'product.webp');

        const first = await prepareMetaCatalogImage(
            BASE + 'product.webp', { uploadRoot: root }
        );

        await createImage(
            directory, 'product.webp', 800, 800
        );

        const second = await prepareMetaCatalogImage(
            BASE + 'product.webp', { uploadRoot: root }
        );

        assert.notEqual(first.url, second.url);
        assert.equal(second.created, true);
    });
});


test('resolves prepared JPEG without modifying it', async () => {
    await withFixture(async (root, directory) => {
        await createImage(directory, 'product.webp');

        const prepared = await prepareMetaCatalogImage(
            BASE + 'product.webp',
            { uploadRoot: root }
        );

        const absolute = path.join(
            root,
            prepared.relative
        );

        const before = await fs.stat(absolute);
        const originalBytes = await fs.readFile(absolute);

        const resolved =
            await resolvePreparedMetaCatalogImage(
                BASE + 'product.webp',
                { uploadRoot: root }
            );

        const after = await fs.stat(absolute);

        assert.equal(resolved.url, prepared.url);
        assert.equal(resolved.bytes, prepared.bytes);
        assert.equal(before.mtimeMs, after.mtimeMs);

        assert.deepEqual(
            await fs.readFile(absolute),
            originalBytes
        );
    });
});

test('resolver never creates missing JPEG derivatives', async () => {
    await withFixture(async (root, directory) => {
        await createImage(directory, 'product.webp');

        await assert.rejects(
            resolvePreparedMetaCatalogImage(
                BASE + 'product.webp',
                { uploadRoot: root }
            )
        );

        await assert.rejects(
            fs.stat(path.join(root, 'meta-catalog')),
            { code: 'ENOENT' }
        );
    });
});

test('resolver rejects a deleted prepared JPEG', async () => {
    await withFixture(async (root, directory) => {
        await createImage(directory, 'product.webp');

        const prepared = await prepareMetaCatalogImage(
            BASE + 'product.webp',
            { uploadRoot: root }
        );

        const absolute = path.join(
            root,
            prepared.relative
        );

        await fs.unlink(absolute);

        await assert.rejects(
            resolvePreparedMetaCatalogImage(
                BASE + 'product.webp',
                { uploadRoot: root }
            )
        );

        await assert.rejects(
            fs.stat(absolute),
            { code: 'ENOENT' }
        );
    });
});

test('resolver rejects outdated JPEG after source changes', async () => {
    await withFixture(async (root, directory) => {
        await createImage(directory, 'product.webp');

        await prepareMetaCatalogImage(
            BASE + 'product.webp',
            { uploadRoot: root }
        );

        await createImage(
            directory,
            'product.webp',
            800,
            800
        );

        await assert.rejects(
            resolvePreparedMetaCatalogImage(
                BASE + 'product.webp',
                { uploadRoot: root }
            )
        );

        const files = await fs.readdir(
            path.join(root, 'meta-catalog/images')
        );

        assert.equal(files.length, 1);
    });
});

test('resolver rejects corrupted prepared JPEG', async () => {
    await withFixture(async (root, directory) => {
        await createImage(directory, 'product.webp');

        const prepared = await prepareMetaCatalogImage(
            BASE + 'product.webp',
            { uploadRoot: root }
        );

        const absolute = path.join(
            root,
            prepared.relative
        );

        const invalid = Buffer.from('invalid JPEG');

        await fs.writeFile(absolute, invalid);

        await assert.rejects(
            resolvePreparedMetaCatalogImage(
                BASE + 'product.webp',
                { uploadRoot: root }
            )
        );

        assert.deepEqual(
            await fs.readFile(absolute),
            invalid
        );
    });
});
