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
    for (const path of [
        '/payment-result',
        '/payment-result?status=success',
        '/payment-result?status=success&orderId=123&token=untrusted',
        '/payment-result?returnUrl=https%3A%2F%2Fexample.invalid%2F&next=%2F%2Fexample.invalid'
    ]) {
        const result = await fetch(base + path, { redirect: 'manual' });
        assert.equal(result.status, 303, path);
        assert.equal(result.headers.get('location'), 'http://localhost:5174/payment-result');
    }

    for (const path of ['/unrecognized?next=/payment-result', '//example.invalid/payment-result']) {
        const result = await fetch(base + path, { redirect: 'manual' });
        assert.equal(result.status, 404, path);
        assert.equal(result.headers.get('location'), null);
    }

    for (const method of ['HEAD', 'POST']) {
        const result = await fetch(base + '/payment-result?status=success', { method, redirect: 'manual' });
        assert.equal(result.status, 404, method);
        assert.equal(result.headers.get('location'), null);
    }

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

test('webhook remains POST-only and forwards the exact body to the fixed local backend', async t => {
    const request = globalThis.fetch;
    const upstream = t.mock.method(globalThis, 'fetch', async () =>
        Response.json({ Status: 200 })
    );
    const server = createServer();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise(resolve => server.close(resolve)));

    const path = '/api/gateway/webhooks/payment';
    const endpoint = `http://127.0.0.1:${server.address().port}${path}`;
    assert.equal((await request(endpoint)).status, 405);
    assert.equal((await request(endpoint + '?unexpected=1', { method: 'POST' })).status, 404);
    assert.equal(upstream.mock.callCount(), 0);

    const body = '{ "payableAmount": 1.20, "checkValue": "fixture" }';
    const response = await request(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { Status: 200 });
    assert.equal(upstream.mock.callCount(), 1);
    const [destination, options] = upstream.mock.calls[0].arguments;
    assert.equal(destination, 'http://127.0.0.1:5001' + path);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.deepEqual(options.body, Buffer.from(body));
});
