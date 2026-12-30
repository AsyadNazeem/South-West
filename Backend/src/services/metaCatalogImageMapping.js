'use strict';

const {
    resolveCatalogueImage
} = require('./catalogueImageResolver');

const {
    isManagedCatalogueImageUrl
} = require('../utils/managedR2Image');

async function mapMetaCatalogImages(
    products,
    {
        resolveImage = resolveCatalogueImage
    } = {}
) {
    if (!Array.isArray(products)) {
        throw new TypeError(
            'Catalog products must be an array'
        );
    }

    const cache = new Map();

    async function resolveUrl(source) {
        if (
            typeof source !== 'string' ||
            !source.trim()
        ) {
            throw new Error(
                'Missing catalog image URL'
            );
        }

        if (!cache.has(source)) {
            const result = await resolveImage(source);

            if (
                typeof result?.url !== 'string' ||
                (
                    !/^https:\/\/api\.southwest\.lk\/uploads\/meta-catalog\/images\/[a-f0-9]{64}\.jpg$/
                        .test(result.url) &&
                    !isManagedCatalogueImageUrl(result.url)
                )
            ) {
                throw new Error(
                    'Invalid prepared Meta image URL'
                );
            }

            cache.set(source, result.url);
        }

        return cache.get(source);
    }

    const mapped = [];

    for (const product of products) {
        const primary = await resolveUrl(
            product.image_link
        );

        const additional = [];

        const seen = new Set([primary]);

        const sources = product.additional_image_link
            ? product.additional_image_link
                .split(',')
                .map(value => value.trim())
                .filter(Boolean)
            : [];

        for (const source of sources) {
            const url = await resolveUrl(source);

            if (!seen.has(url)) {
                seen.add(url);
                additional.push(url);
            }
        }

        mapped.push({
            ...product,
            image_link: primary,
            additional_image_link:
                additional.join(',')
        });
    }

    return mapped;
}

module.exports = {
    mapMetaCatalogImages
};
