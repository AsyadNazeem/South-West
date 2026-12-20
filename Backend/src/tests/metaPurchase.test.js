'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { configuration, purchasePayload, clientAddress, grantExpiry, enqueuePurchase, send } = require('../services/metaPurchase');

const env = { NODE_ENV: 'production', APP_ENV: 'production', META_CAPI_ENABLED: 'true',
    META_CAPI_MATCHING_POLICY: 'ip_ua', META_CAPI_TRUSTED_PROXY_IP: '127.0.0.1', META_PIXEL_ID: '12345678', META_CAPI_ACCESS_TOKEN: 'mock-token-only-for-tests',
    META_GRAPH_API_VERSION: 'v26.0', META_CAPI_TEST_EVENT_CODE: 'TEST123' };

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


const {
    externalId,
    policyAcceptsGrant,
    matchingDataAllowed
} = require('../services/metaPurchase');

const restrictedEnv = {
    ...env,
    META_CAPI_MATCHING_POLICY: 'external_id_ua',
    META_CAPI_TRUSTED_PROXY_IP: ''
};

function restrictedGrant() {
    return '123e4567-e89b-82d3-a456-426614174000:' + Date.now();
}

test('restricted configuration requires no trusted proxy', () => {
    assert.ok(configuration(restrictedEnv));
    assert.equal(
        configuration(restrictedEnv).matchingPolicy,
        'external_id_ua'
    );

    assert.equal(configuration({
        ...restrictedEnv,
        META_CAPI_MATCHING_POLICY: 'ip_ua'
    }), null);
});

test('restricted matching requires renewed advertising consent', () => {
    const grant = restrictedGrant();
    const legacy = grant.replace('-82d3-', '-42d3-');

    assert.equal(policyAcceptsGrant('external_id_ua', grant), true);
    assert.equal(policyAcceptsGrant('external_id_ua', legacy), false);
    assert.equal(policyAcceptsGrant('ip_ua', grant), false);
    assert.equal(policyAcceptsGrant('ip_ua', legacy), true);
});

test('external identifiers use deterministic domain-separated hashing', () => {
    const grant = restrictedGrant();

    const expected = require('node:crypto')
        .createHash('sha256')
        .update('southwest-meta-external-id-v1:' + grant)
        .digest('hex');

    assert.equal(externalId(grant), expected);
    assert.match(expected, /^[a-f0-9]{64}$/);
});

test('restricted payload does not inspect IP or proxy headers', () => {
    const grant = restrictedGrant();

    const req = {
        get socket() {
            throw new Error('IP inspection forbidden');
        },
        get(key) {
            assert.equal(key, 'user-agent');
            return 'FixtureBrowser';
        }
    };

    const payload = purchasePayload(
        { total_amount: 6000 },
        [{ variantId: 174, quantity: 1, lineTotal: 6000 }],
        null,
        req,
        '',
        'external_id_ua',
        grant
    );

    assert.deepEqual(payload.user_data, {
        external_id: [externalId(grant)],
        client_user_agent: 'FixtureBrowser'
    });

    assert.equal(payload.custom_data.value, 6000);
    assert.deepEqual(payload.custom_data.content_ids, ['sw-v-174']);
    assert.equal(JSON.stringify(payload).includes(grant), false);
});

test('restricted worker rejects legacy IP and unexpected matching fields', () => {
    const grant = restrictedGrant();

    const valid = {
        external_id: [externalId(grant)],
        client_user_agent: 'FixtureBrowser'
    };

    assert.equal(
        matchingDataAllowed(valid, 'external_id_ua', grant), true
    );

    for (const data of [
        { ...valid, client_ip_address: '192.0.2.1' },
        { ...valid, em: ['unexpected'] },
        { ...valid, ph: ['unexpected'] },
        { ...valid, external_id: ['incorrect'] },
        { client_ip_address: '192.0.2.1', client_user_agent: 'Fixture' }
    ]) {
        assert.equal(
            matchingDataAllowed(data, 'external_id_ua', grant),
            false
        );
    }
});

test('restricted checkout rejects legacy consent before database access', async () => {
    const grant = restrictedGrant().replace('-82d3-', '-42d3-');

    const db = new Proxy({}, {
        get() { throw new Error('Unexpected database access'); }
    });

    const req = {
        get: key => ({
            origin: 'https://southwest.lk',
            'x-meta-advertising-grant': grant
        })[key]
    };

    assert.equal(await enqueuePurchase(
        db, req, {}, 'cash', [], null, restrictedEnv
    ), undefined);
});
