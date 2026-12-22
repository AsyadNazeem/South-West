'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { configuration, purchasePayload, clientAddress, grantExpiry, enqueuePurchase, send } = require('../services/metaPurchase');

const env = { NODE_ENV: 'production', APP_ENV: 'production', META_CAPI_ENABLED: 'true',
    META_CAPI_MATCHING_POLICY: 'ip_ua', META_CAPI_TRUSTED_PROXY_IP: '127.0.0.1', META_PIXEL_ID: '12345678', META_CAPI_ACCESS_TOKEN: 'mock-token-only-for-tests',
    META_GRAPH_API_VERSION: 'v26.0', META_CAPI_EVENT_ID_SECRET: 'ab'.repeat(32), META_CAPI_TEST_EVENT_CODE: 'TEST123' };

test('CAPI configuration fails closed for missing credentials, approval or production context', () => {
    assert.ok(configuration(env));
    for (const key of ['APP_ENV', 'META_CAPI_ENABLED', 'META_CAPI_MATCHING_POLICY', 'META_CAPI_ACCESS_TOKEN', 'META_GRAPH_API_VERSION']) {
        assert.equal(configuration({ ...env, [key]: '' }), null);
    }
});

test('normal, bundle and mixed payloads use authoritative order totals and no component revenue', () => {
    const product = { variantId: '11', quantity: 2, lineTotal: '32.00', email: 'private@example.test' };
    const combo = { sku: 'BUNDLE', quantity: 3, unit_price: '50.00', components: [product] };
    for (const [items, bundles, ids] of [[[product], [], ['sw-v-11']], [[], [combo], ['combo-BUNDLE']],
        [[product], [combo], ['sw-v-11', 'combo-BUNDLE']]]) {
        const data = purchasePayload({ total_amount: '195.00' }, items, { groups: bundles },
            { socket: { remoteAddress: '127.0.0.1' }, get: key => key === 'user-agent' ? 'Fixture' : '192.0.2.1' }, '127.0.0.1');
        assert.deepEqual(data.custom_data.content_ids, ids);
        assert.equal(data.custom_data.value, 195);
        assert.doesNotMatch(JSON.stringify(data), /private@example/);
    }
});

test('mock transport keeps the token in the authorization header and classifies retryable responses', async () => {
    const config = configuration(env);
    const event = { event_name: 'Purchase', event_id: 'shared-id' };
    assert.equal(await send(config, event, async (url, options) => {
        assert.equal(url, 'https://graph.facebook.com/v26.0/12345678/events');
        assert.equal(options.headers.Authorization, 'Bearer ' + env.META_CAPI_ACCESS_TOKEN);
        assert.deepEqual(JSON.parse(options.body), { data: [event], test_event_code: 'TEST123' });
        return Response.json({ events_received: 1 });
    }), 'sent');
    for (const status of [408, 429, 500, 503]) assert.equal(await send(config, event, async () => new Response(null, { status })), 'retry');
    assert.equal(await send(config, event, async () => new Response(null, { status: 400 })), 'discard');
    assert.equal(await send(config, event, async () => { throw new Error('mock timeout'); }), 'retry');
});

test('matching ignores Express req.ip and rejects untrusted peers or forwarded chains', () => {
    const request = (peer, forwarded) => ({ ip: '203.0.113.3',
        socket: { remoteAddress: peer }, get: () => forwarded });
    assert.equal(clientAddress(request('192.0.2.2', '198.51.100.1'), '127.0.0.1'), null);
    assert.equal(clientAddress(request('127.0.0.1', '192.0.2.2, 198.51.100.1'), '127.0.0.1'), null);
    assert.equal(clientAddress(request('::ffff:127.0.0.1', '198.51.100.1'), '127.0.0.1'), '198.51.100.1');
});

test('disabled CAPI does not inspect matching inputs or touch the outbox', async () => {
    const forbidden = new Proxy({}, { get() { throw new Error('unexpected access'); } });
    assert.equal(await enqueuePurchase(forbidden, forbidden, forbidden, 'cash', [], null,
        { ...env, META_CAPI_ENABLED: 'false' }), undefined);
});

test('expired browser credentials cannot be registered again', () => {
    const issued = 1700000000000;
    const grant = '123e4567-e89b-42d3-a456-426614174000:' + issued;
    const end = issued + 30 * 24 * 60 * 60 * 1000;
    assert.equal(grantExpiry(grant, end - 1).getTime(), end);
    assert.equal(grantExpiry(grant, end), null);
    assert.equal(grantExpiry(grant, issued - 61000), null);
});

test('isolated outbox errors retain an opaque event ID for both normal and combo purchases', async () => {
    const checkout = { socket: { remoteAddress: '127.0.0.1' }, get: key => ({
        origin: 'https://southwest.lk', 'user-agent': 'Fixture', 'x-forwarded-for': '192.0.2.1',
        'x-meta-advertising-grant': '123e4567-e89b-42d3-a456-426614174000:' + Date.now()
    })[key] };
    for (const combos of [null, { groups: [{ sku: 'KIT', quantity: 2, unit_price: '15.00' }] }]) {
        const id = await enqueuePurchase({ async query(_sql, options) {
            assert.equal(options.transaction, null);
            throw new Error('fixture deadlock');
        } }, checkout, { id: 1, total_amount: 50 }, 'cash',
        combos ? [] : [{ variantId: '17', quantity: 1, lineTotal: 50 }], combos, env);
        assert.match(id, /^[a-f0-9-]{36}$/);
    }
});
