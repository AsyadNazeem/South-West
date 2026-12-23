'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {validPayload} = require('./merchantOffers');

const MAX_HTML_BYTES = 4 * 1024 * 1024;
const SUCCESS_TTL = 6 * 60 * 60 * 1000;
const RETRY_TTL = 15 * 60 * 1000;

function extractProducts(html) {
    const products = [];

    function visit(value) {
        if (Array.isArray(value)) {
            value.forEach(visit);
            return;
        }

        if (!value || typeof value !== 'object') return;

        const types = Array.isArray(value['@type'])
            ? value['@type']
            : [value['@type']];

        if (types.includes('Product')) products.push(value);

        if (value['@graph']) visit(value['@graph']);
    }

    const scripts = html.matchAll(
        /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi
    );

    for (const script of scripts) {
        try {
            visit(JSON.parse(script[1]));
        } catch {
            // Invalid JSON cannot grant approval.
        }
    }

    return products;
}

function matchesProduct(product, attributes, review) {
    const offers = Array.isArray(product.offers)
        ? product.offers
        : [product.offers];

    const brand = typeof product.brand === 'string'
        ? product.brand
        : product.brand?.name;

    const availability = {
        IN_STOCK:'InStock',
        OUT_OF_STOCK:'OutOfStock'
    }[attributes.availability];

    const condition = {
        NEW:'NewCondition',
        USED:'UsedCondition',
        REFURBISHED:'RefurbishedCondition'
    }[attributes.condition];

    function schemaMatches(value, expected) {
        return Boolean(expected) && [
            expected,
            'https://schema.org/' + expected,
            'http://schema.org/' + expected
        ].includes(value);
    }

    if (product.url !== attributes.link) return false;

    if (
        attributes.brand &&
        String(brand || '').trim().toLowerCase() !==
        attributes.brand.trim().toLowerCase()
    ) return false;

    if (
        !review?.sku ||
        String(product.sku || '') !== String(review.sku)
    ) return false;

    if (!product.name || !product.image) return false;

    return offers.some(offer => {
        if (!offer || offer.url !== attributes.link) {
            return false;
        }

        const price = String(offer.price ?? '');

        if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(price)) {
            return false;
        }

        const [whole, fraction = ''] = price.split('.');

        const micros =
            BigInt(whole) * 1000000n +
            BigInt(fraction.padEnd(2, '0')) * 10000n;

        return (
            micros.toString() === attributes.price.amountMicros &&
            offer.priceCurrency === 'LKR' &&
            schemaMatches(offer.availability, availability) &&
            schemaMatches(
                offer.itemCondition || product.itemCondition,
                condition
            )
        );
    });
}

async function validateProductCrawl(
    row,
    {transport = fetch} = {}
) {
    if (!validPayload(row.payload)) return false;

    const attributes = row.payload.productAttributes;

    const response = await transport(attributes.link, {
        redirect:'error',
        signal:AbortSignal.timeout(10000),
        headers:{
            'User-Agent':'SouthWest-Catalogue-Validator/1.0',
            'Accept':'text/html'
        }
    });

    try {
        if (
            response.status !== 200 ||
            response.url !== attributes.link ||
            !response.headers.get('content-type')
                ?.toLowerCase().includes('text/html')
        ) return false;

        if (!response.body) return false;

        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;

        try {
            while (true) {
                const {done, value} = await reader.read();

                if (done) break;

                size += value.byteLength;

                if (size > MAX_HTML_BYTES) return false;

                chunks.push(Buffer.from(value));
            }
        } finally {
            await reader.cancel().catch(() => {});
        }

        const products = extractProducts(
            Buffer.concat(chunks).toString('utf8')
        );

        return products.length === 1 &&
            matchesProduct(
                products[0],
                attributes,
                row.review
            );
    } finally {
        if (!response.bodyUsed) {
            await response.body?.cancel().catch(() => {});
        }
    }
}

function fingerprint(row) {
    return createHash('sha256')
        .update(JSON.stringify({
            version:1,
            payload:row.payload,
            sku:row.review?.sku
        }))
        .digest('hex');
}

function withhold(row, code) {
    const {payload, hash, ...rest} = row;

    return {
        ...rest,
        reasons:[
            ...row.reasons,
            {code, classification:'temporary'}
        ]
    };
}

async function readCache(directory, id) {
    if (!directory) return null;

    try {
        const file = path.join(directory, id + '.json');
        const info = await fs.lstat(file);

        if (
            !info.isFile() ||
            info.isSymbolicLink() ||
            info.size > 4096 ||
            (info.mode & 0o077) !== 0
        ) return null;

        const value = JSON.parse(
            await fs.readFile(file, 'utf8')
        );

        if (
            typeof value.passed !== 'boolean' ||
            !Number.isSafeInteger(value.checkedAt) ||
            value.checkedAt > Date.now() ||
            !/^[a-f0-9]{64}$/.test(value.fingerprint)
        ) return null;

        return value;
    } catch {
        return null;
    }
}

async function writeCache(directory, id, value) {
    if (!directory) return;

    const target = path.join(directory, id + '.json');
    const temp = target + '.' + randomUUID() + '.tmp';

    try {
        await fs.writeFile(temp, JSON.stringify(value), {
            mode:0o600,
            flag:'wx'
        });

        await fs.rename(temp, target);
    } finally {
        await fs.unlink(temp).catch(() => {});
    }
}

async function validateCatalogueCrawl(
    rows,
    {
        validate = validateProductCrawl,
        deadline = Date.now() + 60000,
        cacheDirectory = process.env.MERCHANT_CRAWL_CACHE_DIR
    } = {}
) {
    const result = [...rows];
    const pending = [];

    if (cacheDirectory) {
        if (!path.isAbsolute(cacheDirectory)) {
            throw new Error('Invalid crawl cache directory');
        }

        await fs.mkdir(cacheDirectory, {
            recursive:true,
            mode:0o700
        });

        const info = await fs.lstat(cacheDirectory);

        if (
            !info.isDirectory() ||
            info.isSymbolicLink() ||
            (info.mode & 0o077) !== 0
        ) {
            throw new Error('Unsafe crawl cache directory');
        }
    }

    for (let index = 0; index < rows.length; index++) {
        const row = rows[index];

        if (!row.payload) continue;

        if (!/^sw-v-[1-9]\d*$/.test(row.offerId)) {
            result[index] = withhold(
                row, 'CRAWL_INVALID_IDENTITY'
            );
            continue;
        }

        const key = fingerprint(row);
        const cached = await readCache(
            cacheDirectory, row.offerId
        );

        if (cached?.fingerprint === key) {
            const age = Date.now() - cached.checkedAt;

            if (cached.passed && age < SUCCESS_TTL) {
                continue;
            }

            if (!cached.passed && age < RETRY_TTL) {
                result[index] = withhold(
                    row, 'CRAWL_VALIDATION_RETRY_REQUIRED'
                );
                continue;
            }
        }

        pending.push({
            index,
            row,
            key,
            lastChecked:cached?.checkedAt || 0
        });
    }

    // Validate never-checked and oldest-checked offers first.
    pending.sort((a,b) => a.lastChecked - b.lastChecked);

    let cursor = 0;

    async function worker() {
        while (cursor < pending.length) {
            const {index,row,key} = pending[cursor++];

            if (Date.now() >= deadline) {
                result[index] = withhold(
                    row, 'CRAWL_VALIDATION_DEFERRED'
                );
                continue;
            }

            let passed = false;
            let code = 'CRAWL_VALIDATION_MISMATCH';

            try {
                passed = await validate(row) === true;
            } catch {
                code = 'CRAWL_VALIDATION_RETRY_REQUIRED';
            }

            await writeCache(cacheDirectory, row.offerId, {
                fingerprint:key,
                checkedAt:Date.now(),
                passed
            });

            if (!passed) {
                result[index] = withhold(row, code);
            }
        }
    }

    await Promise.all([worker(), worker()]);

    return result;
}

module.exports = {
    extractProducts,
    matchesProduct,
    fingerprint,
    validateProductCrawl,
    validateCatalogueCrawl
};
