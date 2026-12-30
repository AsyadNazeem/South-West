'use strict';

const {
    validateMetaCatalog
} = require('./metaCatalogGuard');

const {
    prepareMetaCatalogImage
} = require('./metaCatalogImages');

function collectCatalogImageSources(rows) {
    validateMetaCatalog(rows);

    const products = rows
        .filter(row => row.product)
        .map(row => row.product);

    const urls = new Set();

    let references = 0;

    function addSource(value) {
        if (
            typeof value !== 'string' ||
            !value.trim()
        ) {
            throw new Error(
                'Missing catalog image source'
            );
        }

        urls.add(value.trim());
        references++;
    }

    for (const product of products) {
        addSource(product.image_link);

        if (product.additional_image_link) {
            for (const url of
                product.additional_image_link.split(',')
            ) {
                addSource(url);
            }
        }
    }

    if (!urls.size) {
        throw new Error('No catalog images found');
    }

    return {
        productVariants: products.length,
        references,
        urls: [...urls]
    };
}

async function prepareMetaCatalogImages(
    rows,
    {
        prepareImage = prepareMetaCatalogImage,
        onProgress = () => {}
    } = {}
) {
    const started = Date.now();

    const sources = collectCatalogImageSources(rows);

    const stats = {
        processed: 0,
        created: 0,
        reused: 0,
        failed: 0
    };

    const outputs = new Map();
    const failures = [];

    for (const url of sources.urls) {
        try {
            const result = await prepareImage(url);

            if (
                !result ||
                typeof result.created !== 'boolean' ||
                typeof result.relative !== 'string' ||
                !/^meta-catalog\/images\/[a-f0-9]{64}\.jpg$/
                    .test(result.relative) ||
                !Number.isSafeInteger(result.bytes) ||
                result.bytes <= 0
            ) {
                throw new Error(
                    'Invalid prepared image result'
                );
            }

            if (result.created) {
                stats.created++;
            } else {
                stats.reused++;
            }

            outputs.set(
                result.relative,
                result.bytes
            );

        } catch (error) {
            stats.failed++;

            failures.push({
                source: url,
                error: error instanceof Error
                    ? error.message
                    : 'Unknown image preparation failure'
            });
        }

        stats.processed++;

        await onProgress({
            ...stats,
            total: sources.urls.length
        });
    }

    const outputBytes = [...outputs.values()]
        .reduce((sum, bytes) => sum + bytes, 0);

    return {
        success: stats.failed === 0,
        productVariants: sources.productVariants,
        references: sources.references,
        uniqueSources: sources.urls.length,
        ...stats,
        uniqueOutputs: outputs.size,
        outputBytes,
        outputs: [...outputs.entries()].map(
            ([relative, bytes]) => ({
                relative,
                bytes
            })
        ),
        failures,
        elapsedMs: Date.now() - started
    };
}

module.exports = {
    collectCatalogImageSources,
    prepareMetaCatalogImages
};
