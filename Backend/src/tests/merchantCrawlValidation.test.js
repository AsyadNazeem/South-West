'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
    extractProducts,
    matchesProduct,
    validateCatalogueCrawl
} = require('../services/merchantCrawlValidation');

const attributes = {
    link:'https://southwest.lk/product/test-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa?variant=1',
    brand:'Example',
    availability:'IN_STOCK',
    condition:'NEW',
    price:{amountMicros:'1500000000'}
};

const review = {sku:'TEST-001'};

function product() {
    return {
        '@type':'Product',
        url:attributes.link,
        name:'Example product',
        sku:review.sku,
        image:['https://example.com/image.jpg'],
        brand:{name:'Example'},
        offers:{
            url:attributes.link,
            price:'1500.00',
            priceCurrency:'LKR',
            availability:'https://schema.org/InStock',
            itemCondition:'https://schema.org/NewCondition'
        }
    };
}

function row(id = 1) {
    return {
        offerId:`sw-v-${id}`,
        reasons:[],
        review,
        payload:{productAttributes:attributes},
        hash:'original'
    };
}

test('extracts Product structured data', () => {
    const html =
        '<script type="application/ld+json">' +
        JSON.stringify({'@graph':[product()]}) +
        '</script>';

    assert.equal(extractProducts(html).length, 1);
});

test('matching product passes', () => {
    assert.equal(
        matchesProduct(product(), attributes, review),
        true
    );
});

test('incorrect price, stock, currency and condition fail', () => {
    for (const change of [
        {price:'1499.99'},
        {priceCurrency:'USD'},
        {availability:'https://schema.org/OutOfStock'},
        {url:'https://southwest.lk/'},
        {itemCondition:'https://schema.org/UsedCondition'}
    ]) {
        const p = product();
        Object.assign(p.offers, change);

        assert.equal(
            matchesProduct(p, attributes, review),
            false
        );
    }
});

test('incorrect SKU and brand fail', () => {
    assert.equal(
        matchesProduct(
            {...product(),sku:'WRONG'},
            attributes,review
        ),
        false
    );

    assert.equal(
        matchesProduct(
            {...product(),brand:{name:'Wrong'}},
            attributes,review
        ),
        false
    );
});

test('failed validation removes submission payload', async () => {
    const original = row();

    const [result] = await validateCatalogueCrawl(
        [original],
        {
            validate:async () => false,
            cacheDirectory:null
        }
    );

    assert.equal(result.payload, undefined);
    assert.equal(result.hash, undefined);
    assert.equal(
        result.reasons[0].code,
        'CRAWL_VALIDATION_MISMATCH'
    );
    assert.ok(original.payload);
});

test('network errors remain retryable', async () => {
    const [result] = await validateCatalogueCrawl(
        [row()],
        {
            cacheDirectory:null,
            validate:async () => {
                throw new Error('Network unavailable');
            }
        }
    );

    assert.equal(result.payload, undefined);
    assert.equal(
        result.reasons[0].code,
        'CRAWL_VALIDATION_RETRY_REQUIRED'
    );
});

test('expired budget prevents requests', async () => {
    const [result] = await validateCatalogueCrawl(
        [row()],
        {
            cacheDirectory:null,
            deadline:Date.now()-1000,
            validate:async () => assert.fail('Unexpected request')
        }
    );

    assert.equal(result.payload, undefined);
    assert.equal(
        result.reasons[0].code,
        'CRAWL_VALIDATION_DEFERRED'
    );
});

test('successful validation is cached across runs', async () => {
    const directory = await fs.mkdtemp(
        path.join(os.tmpdir(),'merchant-crawl-')
    );

    try {
        let calls = 0;

        const options = {
            cacheDirectory:directory,
            validate:async () => {
                calls++;
                return true;
            }
        };

        await validateCatalogueCrawl([row()], options);
        const [result] = await validateCatalogueCrawl(
            [row()], options
        );

        assert.equal(calls, 1);
        assert.ok(result.payload);
    } finally {
        await fs.rm(directory,{recursive:true,force:true});
    }
});

test('changed price invalidates previous crawl approval', async () => {
    const directory = await fs.mkdtemp(
        path.join(os.tmpdir(),'merchant-crawl-')
    );

    try {
        let calls = 0;

        const options = {
            cacheDirectory:directory,
            validate:async () => {
                calls++;
                return true;
            }
        };

        await validateCatalogueCrawl([row()], options);

        const changed = structuredClone(row());

        changed.payload.productAttributes.price.amountMicros =
            '1600000000';

        await validateCatalogueCrawl([changed], options);

        assert.equal(calls, 2);
    } finally {
        await fs.rm(directory,{recursive:true,force:true});
    }
});

test('never-checked products receive priority', async () => {
    const directory = await fs.mkdtemp(
        path.join(os.tmpdir(),'merchant-crawl-')
    );

    try {
        await validateCatalogueCrawl([row(1)], {
            cacheDirectory:directory,
            validate:async () => true
        });

        const changed = structuredClone(row(1));

        changed.payload.productAttributes.price.amountMicros =
            '1600000000';

        const order = [];

        await validateCatalogueCrawl(
            [changed,row(2)],
            {
                cacheDirectory:directory,
                validate:async item => {
                    order.push(item.offerId);
                    return true;
                }
            }
        );

        assert.equal(order[0], 'sw-v-2');
    } finally {
        await fs.rm(directory,{recursive:true,force:true});
    }
});
