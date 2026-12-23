'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');

const {
    mapMerchantCatalogueImages
} = require('../services/merchantCatalogueImages');

const base =
    'https://southwest-cdn.southwestcomputersystem.workers.dev';

process.env.R2_PUBLIC_BASE_URL = base;

const cdn =
    `${base}/meta-catalog/images/${'a'.repeat(64)}.jpg`;

const local =
    'https://api.southwest.lk/uploads/items/images/test.webp';

function fixture() {
    return {
        offerId: 'sw-v-1',
        reasons: [],
        hash: 'original-hash',
        payload: {
            offerId: 'sw-v-1',
            contentLanguage: 'en',
            feedLabel: 'LK',
            productAttributes: {
                title: 'Test Product',
                description: 'Test product description',
                link: 'https://southwest.lk/product/test-product-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa?variant=1',
                imageLink: local,
                additionalImageLinks: [],
                availability: 'IN_STOCK',
                condition: 'NEW',
                price: {
                    amountMicros: '5000000000',
                    currencyCode: 'LKR'
                },
                brand: 'Test Brand',
                mpn: 'TEST-001',
                shippingWeight: {
                    value: 1,
                    unit: 'kg'
                }
            }
        }
    };
}

test('disabled mode preserves existing catalogue', async () => {
    const rows = [fixture()];

    const result = await mapMerchantCatalogueImages(
        rows,
        {enabled:false}
    );

    assert.equal(result, rows);
});

test('apply mode maps images to Cloudflare', async () => {
    const row = fixture();

    const [result] = await mapMerchantCatalogueImages(
        [row],
        {
            enabled:true,
            apply:true,
            synchronizer:{
                syncSource:async () => ({url:cdn})
            }
        }
    );

    assert.equal(
        result.payload.productAttributes.imageLink,
        cdn
    );

    assert.equal(
        result.hash,
        createHash('sha256')
            .update(JSON.stringify(result.payload))
            .digest('hex')
    );

    assert.notEqual(result.hash, row.hash);
});

test('dry run resolves images without uploading', async () => {
    let uploads = 0;

    const [result] = await mapMerchantCatalogueImages(
        [fixture()],
        {
            enabled:true,
            apply:false,
            synchronizer:{
                async syncSource() {
                    uploads++;
                    return {url:cdn};
                }
            },
            resolveImage:async () => ({url:cdn})
        }
    );

    assert.equal(uploads, 0);

    assert.equal(
        result.payload.productAttributes.imageLink,
        cdn
    );
});

test('failed synchronization preserves local payload', async () => {
    const row = fixture();

    const [result] = await mapMerchantCatalogueImages(
        [row],
        {
            enabled:true,
            apply:true,
            synchronizer:{
                async syncSource() {
                    throw new Error('Simulated R2 outage');
                }
            }
        }
    );

    assert.equal(result, row);
    assert.equal(result.hash, row.hash);
});

test('rejects unauthorized external image URLs', async () => {
    const row = fixture();

    const [result] = await mapMerchantCatalogueImages(
        [row],
        {
            enabled:true,
            resolveImage:async () => ({
                url:'https://example.com/image.jpg'
            })
        }
    );

    assert.equal(result, row);
});

test('deduplicates image synchronization across offers', async () => {
    let calls = 0;

    await mapMerchantCatalogueImages(
        [fixture(), fixture()],
        {
            enabled:true,
            apply:true,
            synchronizer:{
                async syncSource() {
                    calls++;
                    return {url:cdn};
                }
            }
        }
    );

    assert.equal(calls, 1);
});

test('removes duplicate additional images', async () => {
    const row = fixture();

    row.payload.productAttributes.additionalImageLinks = [
        local,
        local
    ];

    const [result] = await mapMerchantCatalogueImages(
        [row],
        {
            enabled:true,
            resolveImage:async () => ({url:cdn})
        }
    );

    assert.deepEqual(
        result.payload.productAttributes.additionalImageLinks,
        []
    );
});

test('preserves excluded offers', async () => {
    const row = {
        offerId:'sw-v-1',
        reasons:[{
            code:'INACTIVE_PRODUCT',
            classification:'excluded'
        }]
    };

    const [result] = await mapMerchantCatalogueImages(
        [row],
        {enabled:true}
    );

    assert.equal(result, row);
});

test('does not mutate original Merchant payload', async () => {
    const row = fixture();

    await mapMerchantCatalogueImages(
        [row],
        {
            enabled:true,
            resolveImage:async () => ({url:cdn})
        }
    );

    assert.equal(
        row.payload.productAttributes.imageLink,
        local
    );
});


test('expired synchronization budget prevents uploads', async () => {
    let uploads = 0;
    const row = fixture();

    const [result] = await mapMerchantCatalogueImages(
        [row],
        {
            enabled: true,
            apply: true,
            deadline: Date.now() - 1000,
            synchronizer: {
                async syncSource() {
                    uploads++;
                    return {url: cdn};
                }
            }
        }
    );

    assert.equal(uploads, 0);
    assert.equal(result, row);
    assert.equal(result.hash, row.hash);
});

test('expired dry-run budget prevents CDN requests', async () => {
    let requests = 0;
    const row = fixture();

    const [result] = await mapMerchantCatalogueImages(
        [row],
        {
            enabled: true,
            apply: false,
            deadline: Date.now() - 1000,
            resolveImage: async () => {
                requests++;
                return {url: cdn};
            }
        }
    );

    assert.equal(requests, 0);
    assert.equal(result, row);
});

test('active synchronization budget permits cached image reuse', async () => {
    let uploads = 0;

    const results = await mapMerchantCatalogueImages(
        [fixture(), fixture()],
        {
            enabled: true,
            apply: true,
            deadline: Date.now() + 60000,
            synchronizer: {
                async syncSource() {
                    uploads++;
                    return {url: cdn};
                }
            }
        }
    );

    assert.equal(uploads, 1);

    for (const result of results) {
        assert.equal(
            result.payload.productAttributes.imageLink,
            cdn
        );
    }
});


test('automation withholds offers during R2 failures', async () => {
    const previous = process.env.MERCHANT_AUTOMATION_ENABLED;

    process.env.MERCHANT_AUTOMATION_ENABLED = 'true';

    try {
        const row = fixture();

        const [result] = await mapMerchantCatalogueImages(
            [row],
            {
                enabled:true,
                apply:true,
                synchronizer:{
                    async syncSource() {
                        throw new Error('Simulated outage');
                    }
                }
            }
        );

        assert.equal(result.payload, undefined);
        assert.equal(result.hash, undefined);
        assert.equal(
            result.reasons[0].code,
            'R2_IMAGE_RETRY_REQUIRED'
        );
        assert.ok(row.payload);
    } finally {
        if (previous === undefined) {
            delete process.env.MERCHANT_AUTOMATION_ENABLED;
        } else {
            process.env.MERCHANT_AUTOMATION_ENABLED = previous;
        }
    }
});
