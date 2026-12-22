'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
    createCatalogueSynchronizer,
    syncCatalogueSources,
    validatePreparedResult,
    isCatalogueR2Enabled
} = require('../services/catalogueR2Sync');

const base =
    'https://southwest-cdn.southwestcomputersystem.workers.dev';

process.env.R2_PUBLIC_BASE_URL = base;

const key =
    `meta-catalog/images/${'a'.repeat(64)}.jpg`;

async function fixture(t, {
    existing = false,
    fail = false
} = {}) {
    const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'catalogue-sync-')
    );

    t.after(() => fs.rm(root, {
        recursive: true,
        force: true
    }));

    const absolute = path.join(root, key);

    await fs.mkdir(path.dirname(absolute), {
        recursive: true
    });

    const body = Buffer.from('mock catalogue image');

    await fs.writeFile(absolute, body);

    const prepared = {
        relative: key,
        bytes: body.length
    };

    let uploaded = 0;
    let checked = 0;
    let verified = 0;
    let present = existing;

    const synchronizer = createCatalogueSynchronizer({
        uploadRoot: root,

        prepareImage: async () => prepared,

        storage: {
            buildPublicUrl: value => `${base}/${value}`,

            async objectExists() {
                checked++;
                return present;
            },

            async uploadImage(value, filename) {
                if (fail) {
                    throw new Error('Simulated upload failure');
                }

                assert.equal(value, key);
                assert.equal(filename, await fs.realpath(absolute));

                uploaded++;
                present = true;
            }
        },

        async verifyImage(url, bytes) {
            assert.equal(url, `${base}/${key}`);
            assert.deepEqual(bytes, body);
            verified++;
        }
    });

    return {
        synchronizer,
        prepared,
        counts: () => ({
            uploaded,
            checked,
            verified
        })
    };
}

test('uploads missing catalogue images', async t => {
    const f = await fixture(t);

    const result = await f.synchronizer.syncSource('source');

    assert.equal(result.uploaded, true);
    assert.equal(result.url, `${base}/${key}`);

    assert.deepEqual(f.counts(), {
        uploaded: 1,
        checked: 1,
        verified: 1
    });
});

test('reuses existing R2 images', async t => {
    const f = await fixture(t, { existing: true });

    const result = await f.synchronizer.syncSource('source');

    assert.equal(result.reused, true);
    assert.equal(f.counts().uploaded, 0);
    assert.equal(f.counts().verified, 1);
});

test('deduplicates identical prepared images', async t => {
    const f = await fixture(t);

    await f.synchronizer.syncSource('source-one');
    await f.synchronizer.syncSource('source-two');

    assert.equal(f.counts().uploaded, 1);
    assert.equal(f.counts().checked, 1);
});

test('deduplicates concurrent synchronization', async t => {
    const f = await fixture(t);

    await Promise.all([
        f.synchronizer.syncSource('one'),
        f.synchronizer.syncSource('two'),
        f.synchronizer.syncSource('three')
    ]);

    assert.equal(f.counts().uploaded, 1);
});

test('reports failed uploads', async t => {
    const f = await fixture(t, { fail: true });

    const result = await syncCatalogueSources(
        ['source'],
        { synchronizer: f.synchronizer }
    );

    assert.equal(result.success, false);
    assert.equal(result.failed, 1);
    assert.equal(result.images.length, 0);
});

test('deduplicates source URLs', async t => {
    const f = await fixture(t);

    const result = await syncCatalogueSources(
        ['source', 'source'],
        { synchronizer: f.synchronizer }
    );

    assert.equal(result.total, 1);
    assert.equal(result.uploaded, 1);
});

test('rejects unsafe prepared image keys', () => {
    assert.throws(() => validatePreparedResult({
        relative: '../private.jpg',
        bytes: 100
    }));
});

test('rejects invalid prepared image sizes', () => {
    assert.throws(() => validatePreparedResult({
        relative: key,
        bytes: 0
    }));
});

test('catalogue activation is independent of website storage', () => {
    const previous = process.env.CATALOGUE_R2_ENABLED;

    try {
        process.env.CATALOGUE_R2_ENABLED = 'false';
        assert.equal(isCatalogueR2Enabled(), false);

        process.env.CATALOGUE_R2_ENABLED = 'true';
        assert.equal(isCatalogueR2Enabled(), true);
    } finally {
        if (previous === undefined) {
            delete process.env.CATALOGUE_R2_ENABLED;
        } else {
            process.env.CATALOGUE_R2_ENABLED = previous;
        }
    }
});
