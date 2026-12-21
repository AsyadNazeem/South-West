'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
    MAX_AGE_MS,
    colomboTimestamp,
    buildAccessConfig,
    publishDirectMetaCatalogFeed
} = require('../services/metaCatalogDirectFeed');

async function fixture(t) {
    const root = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), 'meta-direct-'))
    );

    t.after(() => fs.rm(root, {
        recursive: true,
        force: true
    }));

    const source = path.join(root, 'source.csv');
    const directory = path.join(root, 'public');

    async function write(value) {
        const data = Buffer.from(value);

        await fs.writeFile(source, data);

        return {
            source,
            directory,
            expectedSha256: crypto.createHash('sha256')
                .update(data)
                .digest('hex')
        };
    }

    return { source, directory, write };
}

test('formats expiry in Sri Lankan time', () => {
    assert.equal(
        colomboTimestamp(Date.parse('2026-12-20T15:00:00Z')),
        '20261220203000'
    );
});

test('generates scoped stale-feed protection', () => {
    const config = buildAccessConfig('20261220211500');

    assert.match(config, /PassengerEnabled off/);
    assert.match(config, /R=503/);
    assert.match(config, /no-store/);
});

test('publishes identical CSV bytes', async t => {
    const f = await fixture(t);
    const result = await publishDirectMetaCatalogFeed(
        await f.write('id,title\nsw-v-1,Test\n')
    );

    assert.equal(
        await fs.readFile(result.destination, 'utf8'),
        'id,title\nsw-v-1,Test\n'
    );

    assert.equal(
        (await fs.stat(result.destination)).mode & 0o777,
        0o644
    );
});

test('updates the published feed', async t => {
    const f = await fixture(t);

    await publishDirectMetaCatalogFeed(await f.write('first'));
    await publishDirectMetaCatalogFeed(await f.write('second'));

    assert.equal(
        await fs.readFile(
            path.join(f.directory, 'products.csv'), 'utf8'
        ),
        'second'
    );
});

test('rejects incorrect checksums and preserves feed', async t => {
    const f = await fixture(t);

    await publishDirectMetaCatalogFeed(await f.write('valid'));

    const options = await f.write('invalid');

    options.expectedSha256 = '0'.repeat(64);

    await assert.rejects(
        publishDirectMetaCatalogFeed(options),
        /checksum mismatch/
    );

    assert.equal(
        await fs.readFile(
            path.join(f.directory, 'products.csv'), 'utf8'
        ),
        'valid'
    );
});

test('rejects stale snapshots', async t => {
    const f = await fixture(t);
    const options = await f.write('old');

    const old = new Date(Date.now() - MAX_AGE_MS - 5000);

    await fs.utimes(f.source, old, old);

    await assert.rejects(
        publishDirectMetaCatalogFeed(options),
        /stale/
    );
});

test('rejects an unmanaged public directory', async t => {
    const f = await fixture(t);

    await fs.mkdir(f.directory);
    await fs.writeFile(
        path.join(f.directory, '.htaccess'),
        '# unrelated application'
    );

    await assert.rejects(
        publishDirectMetaCatalogFeed(await f.write('valid')),
        /Unmanaged/
    );
});

test('rejects a symlink public directory', async t => {
    const f = await fixture(t);

    await fs.symlink(
        path.dirname(f.source),
        f.directory
    );

    await assert.rejects(
        publishDirectMetaCatalogFeed(await f.write('valid')),
        /Unsafe/
    );
});

test('leaves no temporary files', async t => {
    const f = await fixture(t);

    await publishDirectMetaCatalogFeed(await f.write('valid'));

    assert.deepEqual(
        (await fs.readdir(f.directory)).sort(),
        ['.htaccess', 'products.csv']
    );
});
