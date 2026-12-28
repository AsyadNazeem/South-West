'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const {
    publishMetaCatalogFeed
} = require('../services/metaCatalogStaticFeed');

const {
    createMetaCatalogStaticRouter
} = require('../routes/metaCatalogStaticRoutes');

const product = {
    id: 'sw-v-125',
    title: 'Samsung Monitor',
    description: 'Test monitor description',
    availability: 'in stock',
    condition: 'new',
    price: '50000.00 LKR',
    link: 'https://southwest.lk/product/samsung-monitor-12345678-1234-1234-1234-123456789012?variant=125',
    image_link: 'https://api.southwest.lk/uploads/meta-catalog/images/' +
        'a'.repeat(64) + '.jpg',
    brand: 'Samsung',
    sale_price: '',
    sale_price_effective_date: '',
    item_group_id: '',
    additional_image_link: ''
};

function rowsFor(overrides = {}) {
    return [{
        id: product.id,
        reasons: [],
        product: {
            ...product,
            ...overrides
        }
    }];
}

async function fixture(t) {
    const temporaryRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), 'meta-feed-test-')
    );

    const uploadRoot = await fs.realpath(temporaryRoot);

    t.after(async () => {
        await fs.rm(uploadRoot, {
            recursive: true,
            force: true
        });
    });

    return {
        uploadRoot,
        filename: path.join(
            uploadRoot,
            'meta-catalog',
            'products.csv'
        ),
        mapImages: async products => products
    };
}

async function startServer(t, options) {
    const app = express();

    app.use(
        '/api/feeds',
        createMetaCatalogStaticRouter(options)
    );

    const server = await new Promise(resolve => {
        const instance = app.listen(
            0,
            '127.0.0.1',
            () => resolve(instance)
        );
    });

    t.after(async () => {
        await new Promise(resolve => {
            server.close(resolve);
        });
    });

    return 'http://127.0.0.1:' +
        server.address().port +
        '/api/feeds/products.csv';
}

test('publishes a valid CSV', async t => {
    const f = await fixture(t);

    const result = await publishMetaCatalogFeed(
        rowsFor(),
        f
    );

    const csv = await fs.readFile(f.filename, 'utf8');

    assert.equal(result.products, 1);
    assert.equal(result.bytes, Buffer.byteLength(csv));
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
    assert.match(csv, /sw-v-125/);
});

test('publishes a valid optional local product video URL', async t => {
    const f = await fixture(t);
    const previous = process.env.FILE_BASE_URL;

    process.env.FILE_BASE_URL = 'https://api.southwest.lk';

    try {
        const videoUrl =
            'https://api.southwest.lk/uploads/items/videos/' +
            '12345678-1234-1234-1234-123456789012.webm';

        await publishMetaCatalogFeed(
            rowsFor({ 'video[0].url': videoUrl }),
            f
        );

        const csv = await fs.readFile(f.filename, 'utf8');
        assert.ok(csv.includes(videoUrl));
    } finally {
        if (previous === undefined) {
            delete process.env.FILE_BASE_URL;
        } else {
            process.env.FILE_BASE_URL = previous;
        }
    }
});

test('rejects an unapproved product video URL', async t => {
    const f = await fixture(t);
    const previous = process.env.FILE_BASE_URL;

    process.env.FILE_BASE_URL = 'https://api.southwest.lk';

    try {
        await assert.rejects(
            publishMetaCatalogFeed(
                rowsFor({
                    'video[0].url':
                        'https://unapproved.invalid/video.webm'
                }),
                f
            ),
            /CSV validation failed/
        );
    } finally {
        if (previous === undefined) {
            delete process.env.FILE_BASE_URL;
        } else {
            process.env.FILE_BASE_URL = previous;
        }
    }
});

test('updates the published price', async t => {
    const f = await fixture(t);

    await publishMetaCatalogFeed(rowsFor(), f);

    await publishMetaCatalogFeed(
        rowsFor({ price: '45000.00 LKR' }),
        f
    );

    const csv = await fs.readFile(f.filename, 'utf8');

    assert.match(csv, /45000.00 LKR/);
    assert.doesNotMatch(csv, /50000.00 LKR/);
});

test('rejects an empty catalog', async t => {
    const f = await fixture(t);

    await assert.rejects(
        publishMetaCatalogFeed([], f)
    );
});

test('rejects duplicate IDs', async t => {
    const f = await fixture(t);

    await assert.rejects(
        publishMetaCatalogFeed(
            [...rowsFor(), ...rowsFor()],
            f
        )
    );
});

test('invalid CSV preserves previous valid feed', async t => {
    const f = await fixture(t);

    await publishMetaCatalogFeed(rowsFor(), f);

    const before = await fs.readFile(f.filename);

    await assert.rejects(
        publishMetaCatalogFeed(
            rowsFor({ price: 'INVALID' }),
            f
        )
    );

    const after = await fs.readFile(f.filename);

    assert.deepEqual(after, before);
});

test('image mapping failure preserves feed', async t => {
    const f = await fixture(t);

    await publishMetaCatalogFeed(rowsFor(), f);

    const before = await fs.readFile(f.filename);

    await assert.rejects(
        publishMetaCatalogFeed(rowsFor(), {
            ...f,
            mapImages: async () => {
                throw new Error('Missing image');
            }
        })
    );

    assert.deepEqual(
        await fs.readFile(f.filename),
        before
    );
});

test('successful publication leaves no temporary files', async t => {
    const f = await fixture(t);

    await publishMetaCatalogFeed(rowsFor(), f);

    const files = await fs.readdir(
        path.dirname(f.filename)
    );

    assert.deepEqual(files, ['products.csv']);
});

test('failed validation leaves no temporary files', async t => {
    const f = await fixture(t);

    await assert.rejects(
        publishMetaCatalogFeed(
            rowsFor({ price: 'INVALID' }),
            f
        )
    );

    const files = await fs.readdir(
        path.dirname(f.filename)
    );

    assert.deepEqual(files, []);
});

test('fresh feed returns HTTP 200 and correct headers', async t => {
    const f = await fixture(t);

    await publishMetaCatalogFeed(rowsFor(), f);

    const url = await startServer(t, f);
    const response = await fetch(url);

    assert.equal(response.status, 200);

    assert.match(
        response.headers.get('content-type'),
        /text\/csv/
    );

    assert.match(
        response.headers.get('cache-control'),
        /no-store/
    );

    assert.match(
        response.headers.get('content-disposition'),
        /attachment/
    );

    assert.match(await response.text(), /sw-v-125/);
});

test('missing feed returns HTTP 503', async t => {
    const f = await fixture(t);
    const url = await startServer(t, f);

    const response = await fetch(url);

    assert.equal(response.status, 503);
    await response.text();
});

test('stale feed returns HTTP 503', async t => {
    const f = await fixture(t);

    await publishMetaCatalogFeed(rowsFor(), f);

    const old = new Date(
        Date.now() - 46 * 60 * 1000
    );

    await fs.utimes(f.filename, old, old);

    const url = await startServer(t, f);
    const response = await fetch(url);

    assert.equal(response.status, 503);
    await response.text();
});

test('HEAD request returns correct file metadata', async t => {
    const f = await fixture(t);

    await publishMetaCatalogFeed(rowsFor(), f);

    const url = await startServer(t, f);

    const response = await fetch(url, {
        method: 'HEAD'
    });

    const stat = await fs.stat(f.filename);

    assert.equal(response.status, 200);

    assert.equal(
        Number(response.headers.get('content-length')),
        stat.size
    );

    assert.equal(await response.text(), '');
});

test('byte range request returns HTTP 206', async t => {
    const f = await fixture(t);

    await publishMetaCatalogFeed(rowsFor(), f);

    const url = await startServer(t, f);

    const response = await fetch(url, {
        headers: {
            Range: 'bytes=0-9'
        }
    });

    assert.equal(response.status, 206);
    assert.equal((await response.arrayBuffer()).byteLength, 10);
});
