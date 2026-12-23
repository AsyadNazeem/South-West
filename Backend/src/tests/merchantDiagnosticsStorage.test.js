'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
    configuration,
    client
} = require('../services/merchantApi');

const {
    readSnapshot,
    refreshDiagnostics
} = require('../services/merchantDiagnosticsStore');

const config = {
    ...configuration({}),
    enabled: true,
    dryRun: false
};

function product(id, overrides = {}) {
    return {
        offerId: 'sw-v-' + id,
        dataSource: config.source,
        contentLanguage: 'en',
        feedLabel: 'LK',
        productStatus: {
            destinationStatuses: [{
                reportingContext: 'FREE_LISTINGS',
                approvedCountries: ['LK']
            }]
        },
        ...overrides
    };
}

function mockClient(pages) {
    const requests = [];

    const api = client({
        config,
        auth: {
            getAccessToken: async () => 'test-token'
        },
        transport: async (url, options) => {
            requests.push({url, options});

            const data = pages.shift();

            if (!data) {
                throw new Error('Unexpected request');
            }

            return {
                ok: true,
                json: async () => data
            };
        },
        pause: async () => {}
    });

    return {api, requests};
}

test('pagination retrieves all matching source products', async () => {
    const {api, requests} = mockClient([
        {
            products: [
                product(1),
                product(2, {
                    dataSource: 'unrelated-source'
                })
            ],
            nextPageToken: 'next-page'
        },
        {
            products: [
                product(3),
                product(4, {feedLabel: 'US'})
            ]
        }
    ]);

    const rows = await api.listProducts();

    assert.deepEqual(
        rows.map(row => row.offerId),
        ['sw-v-1', 'sw-v-3']
    );

    assert.equal(requests.length, 2);

    assert.equal(
        new URL(requests[1].url)
            .searchParams.get('pageToken'),
        'next-page'
    );

    assert.ok(requests.every(
        row => row.options.method === 'GET'
    ));
});

test('repeated page token is rejected', async () => {
    const {api} = mockClient([
        {products: [], nextPageToken: 'repeat'},
        {products: [], nextPageToken: 'repeat'}
    ]);

    await assert.rejects(
        api.listProducts(),
        /MERCHANT_INVALID_PAGE_TOKEN/
    );
});

test('malformed product collection is rejected', async () => {
    const {api} = mockClient([
        {products: 'invalid'}
    ]);

    await assert.rejects(
        api.listProducts(),
        /MERCHANT_INVALID_DIAGNOSTICS/
    );
});

test('aborted diagnostics request makes no API call', async () => {
    const {api, requests} = mockClient([]);

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
        api.listProducts({signal: controller.signal})
    );

    assert.equal(requests.length, 0);
});

test('private diagnostics storage and recovery', async t => {
    const oldEnabled = process.env.MERCHANT_DIAGNOSTICS_ENABLED;
    const oldDir = process.env.MERCHANT_DIAGNOSTICS_DIR;

    const dir = await fs.realpath(
        await fs.mkdtemp(
            path.join(os.tmpdir(), 'merchant-diagnostics-')
        )
    );

    await fs.chmod(dir, 0o700);

    process.env.MERCHANT_DIAGNOSTICS_ENABLED = 'true';
    process.env.MERCHANT_DIAGNOSTICS_DIR = dir;

    const file = path.join(dir, 'diagnostics.json');

    let calls = 0;

    const api = {
        listProducts: async () => {
            calls++;
            return [product(1), product(2)];
        }
    };

    try {
        await t.test('initial snapshot is unavailable', async () => {
            const result = await readSnapshot();

            assert.equal(result.enabled, true);
            assert.equal(result.available, false);
        });

        await t.test('successful refresh creates private snapshot', async () => {
            const result = await refreshDiagnostics({
                api, config
            });

            assert.equal(result.outcome, 'refreshed');
            assert.equal(result.approved, 2);

            const stat = await fs.stat(file);

            assert.equal(stat.mode & 0o777, 0o600);
        });

        await t.test('fresh snapshot avoids repeat Google requests', async () => {
            const result = await refreshDiagnostics({
                api, config
            });

            assert.equal(result.outcome, 'cached');
            assert.equal(calls, 1);
        });

        await t.test('failed refresh preserves previous snapshot', async () => {
            const data = JSON.parse(
                await fs.readFile(file, 'utf8')
            );

            data.checkedAt = new Date(
                Date.now() - 7200000
            ).toISOString();

            await fs.writeFile(
                file, JSON.stringify(data)
            );

            const previous = await fs.readFile(file, 'utf8');

            await assert.rejects(refreshDiagnostics({
                config,
                api: {
                    listProducts: async () => {
                        throw new Error('Google unavailable');
                    }
                }
            }));

            assert.equal(
                await fs.readFile(file, 'utf8'),
                previous
            );

            assert.equal(
                (await readSnapshot()).stale,
                true
            );
        });

        await t.test('dry-run never refreshes diagnostics', async () => {
            const result = await refreshDiagnostics({
                api,
                config: {...config, dryRun: true}
            });

            assert.equal(result.outcome, 'disabled');
            assert.equal(calls, 1);
        });

        await t.test('unsafe directory permissions are rejected', async () => {
            await fs.chmod(dir, 0o755);

            try {
                await assert.rejects(
                    readSnapshot(),
                    /MERCHANT_DIAGNOSTICS_DIR_UNSAFE/
                );
            } finally {
                await fs.chmod(dir, 0o700);
            }
        });

        await t.test('disabled diagnostics do not expose snapshots', async () => {
            process.env.MERCHANT_DIAGNOSTICS_ENABLED = 'false';

            assert.deepEqual(await readSnapshot(), {
                enabled: false,
                available: false
            });
        });
    } finally {
        if (oldEnabled === undefined) {
            delete process.env.MERCHANT_DIAGNOSTICS_ENABLED;
        } else {
            process.env.MERCHANT_DIAGNOSTICS_ENABLED = oldEnabled;
        }

        if (oldDir === undefined) {
            delete process.env.MERCHANT_DIAGNOSTICS_DIR;
        } else {
            process.env.MERCHANT_DIAGNOSTICS_DIR = oldDir;
        }

        await fs.rm(dir, {
            recursive: true,
            force: true
        });
    }
});
