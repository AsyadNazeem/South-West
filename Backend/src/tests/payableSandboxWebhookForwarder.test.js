'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../../scripts/payable-sandbox-webhook.cjs');

test('sandbox return and logo stay on the documented local origin', async t => {
    const server = createServer();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise(resolve => server.close(resolve)));

    const address = server.address();
    const base = `http://127.0.0.1:${address.port}`;
    const result = await fetch(`${base}/payment-result`, {
        redirect: 'manual'
    });

    assert.equal(result.status, 303);
    assert.equal(
        result.headers.get('location'),
        'http://localhost:5174/payment-result'
    );

    const logo = await fetch(`${base}/SWLogo.png`);
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get('content-type'), 'image/png');
    assert.deepEqual(
        Array.from(new Uint8Array(await logo.arrayBuffer()).slice(0, 8)),
        [137, 80, 78, 71, 13, 10, 26, 10]
    );

    const otherAsset = await fetch(`${base}/favicon.svg`);
    assert.equal(otherAsset.status, 404);
});
