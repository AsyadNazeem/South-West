'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const {
    createMetaCatalogRouter
} = require('../routes/metaCatalogRoutes');

function validRow(id = 1) {
    return {
        id: `sw-v-${id}`,
        reasons: [],
        product: {
            id: `sw-v-${id}`,
            title: 'Test Product',
            description: 'Test description',
            availability: 'in stock',
            condition: 'new',
            price: '1000.00 LKR',
            link: 'https://southwest.lk/product/test',
            image_link: 'https://api.southwest.lk/uploads/test.webp',
            brand: 'Test Brand'
        }
    };
}

const PREPARED_IMAGE_URL =
    'https://api.southwest.lk/uploads/meta-catalog/images/' +
    'a'.repeat(64) + '.jpg';

async function mockMapImages(products) {
    return products.map(product => ({
        ...product,
        image_link: PREPARED_IMAGE_URL,
        additional_image_link: ''
    }));
}

async function withServer(
    loadCatalog,
    callback,
    mapImages = mockMapImages
) {
    const app = express();

    app.use('/api/feeds', createMetaCatalogRouter({
        loadCatalog,
        mapImages
    }));

    const server = await new Promise((resolve, reject) => {
        const instance = app.listen(
            0,
            '127.0.0.1',
            () => resolve(instance)
        );

        instance.once('error', reject);
    });

    const url =
        `http://127.0.0.1:${server.address().port}` +
        '/api/feeds/meta-products.csv';

    try {
        await callback(url);
    } finally {
        await new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections();
        });
    }
}

async function assertUnavailable(url) {
    const response = await fetch(url);

    assert.equal(response.status, 503);

    assert.match(
        response.headers.get('content-type'),
        /application\/json/
    );

    assert.equal(
        response.headers.get('cache-control'),
        'no-store'
    );

    assert.deepEqual(await response.json(), {
        error: 'Catalog feed temporarily unavailable'
    });
}

test('returns CSV for a healthy catalog', async () => {
    await withServer(
        async () => [validRow()],
        async url => {
            const response = await fetch(url);

            assert.equal(response.status, 200);

            assert.match(
                response.headers.get('content-type'),
                /text\/csv/
            );

            assert.match(await response.text(), /sw-v-1,/);
        }
    );
});

test('returns 503 when catalog retrieval fails', async () => {
    await withServer(
        async () => {
            throw new Error('Simulated database failure');
        },
        assertUnavailable
    );
});

test('returns 503 for an empty catalog', async () => {
    await withServer(
        async () => [],
        assertUnavailable
    );
});

test('returns 503 for duplicate product IDs', async () => {
    await withServer(
        async () => [validRow(1), validRow(1)],
        assertUnavailable
    );
});

test('returns 503 for widespread image failure', async () => {
    const rows = [
        validRow(1),
        ...Array.from({ length: 99 }, (_, i) => ({
            id: `sw-v-${i + 2}`,
            reasons: ['MISSING_VALID_IMAGE'],
            product: null
        }))
    ];

    await withServer(
        async () => rows,
        assertUnavailable
    );
});

test('allows legitimate product retirement', async () => {
    const rows = [
        validRow(1),
        {
            id: 'sw-v-2',
            reasons: ['INACTIVE_PRODUCT'],
            product: null
        }
    ];

    await withServer(
        async () => rows,
        async url => {
            const response = await fetch(url);
            const csv = await response.text();

            assert.equal(response.status, 200);
            assert.match(csv, /sw-v-1,/);
            assert.doesNotMatch(csv, /sw-v-2,/);
        }
    );
});

test('concurrent requests share feed generation', async () => {
    let calls = 0;
    let release;
    let notifyStarted;

    const started = new Promise(resolve => {
        notifyStarted = resolve;
    });

    const gate = new Promise(resolve => {
        release = resolve;
    });

    await withServer(
        async () => {
            calls++;
            notifyStarted();
            await gate;
            return [validRow()];
        },
        async url => {
            const requests = [];

            try {
                requests.push(fetch(url));

                await started;

                for (let i = 0; i < 4; i++) {
                    requests.push(fetch(url));
                }

                await new Promise(resolve =>
                    setTimeout(resolve, 250)
                );
            } finally {
                release();
            }

            const responses = await Promise.all(requests);

            const bodies = await Promise.all(
                responses.map(response => response.text())
            );

            assert.ok(
                responses.every(response => response.status === 200)
            );

            assert.ok(
                bodies.every(body => body === bodies[0])
            );

            assert.equal(calls, 1);
        }
    );
});

test('recovers successfully after a failed generation', async () => {
    let calls = 0;

    await withServer(
        async () => {
            calls++;

            if (calls === 1) {
                throw new Error('Temporary failure');
            }

            return [validRow()];
        },
        async url => {
            await assertUnavailable(url);

            const response = await fetch(url);

            assert.equal(response.status, 200);
            assert.match(await response.text(), /sw-v-1,/);
            assert.equal(calls, 2);
        }
    );
});


test('returns prepared JPEG URLs in the CSV', async () => {
    await withServer(
        async () => [validRow()],
        async url => {
            const response = await fetch(url);
            const csv = await response.text();

            assert.equal(response.status, 200);
            assert.ok(csv.includes(PREPARED_IMAGE_URL));
            assert.doesNotMatch(csv, /\.webp/);
        }
    );
});

test('returns 503 when JPEG mapping fails', async () => {
    await withServer(
        async () => [validRow()],
        assertUnavailable,
        async () => {
            throw new Error('Prepared JPEG unavailable');
        }
    );
});

test('recovers after a temporary JPEG mapping failure', async () => {
    let calls = 0;

    await withServer(
        async () => [validRow()],
        async url => {
            await assertUnavailable(url);

            const response = await fetch(url);
            const csv = await response.text();

            assert.equal(response.status, 200);
            assert.ok(csv.includes(PREPARED_IMAGE_URL));
            assert.equal(calls, 2);
        },
        async products => {
            calls++;

            if (calls === 1) {
                throw new Error('Temporary image failure');
            }

            return mockMapImages(products);
        }
    );
});

test('validates catalog before resolving JPEG images', async () => {
    let mappingCalls = 0;

    await withServer(
        async () => [validRow(1), validRow(1)],
        assertUnavailable,
        async products => {
            mappingCalls++;
            return mockMapImages(products);
        }
    );

    assert.equal(mappingCalls, 0);
});

test('preserves additional prepared JPEG URLs', async () => {
    const additional =
        'https://api.southwest.lk/uploads/meta-catalog/images/' +
        'b'.repeat(64) + '.jpg';

    await withServer(
        async () => [validRow()],
        async url => {
            const response = await fetch(url);
            const csv = await response.text();

            assert.equal(response.status, 200);
            assert.ok(csv.includes(PREPARED_IMAGE_URL));
            assert.ok(csv.includes(additional));
        },
        async products => products.map(product => ({
            ...product,
            image_link: PREPARED_IMAGE_URL,
            additional_image_link: additional
        }))
    );
});
