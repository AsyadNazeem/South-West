'use strict';

const PRODUCT_IMAGE_KEY =
    /^items\/images\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?:-(?:320|640|1200))?\.webp$/;

const CATALOGUE_JPEG_KEY =
    /^meta-catalog\/images\/[a-f0-9]{64}\.jpg$/;

function getManagedR2Key(value) {
    if (typeof value !== 'string' || !value) {
        return null;
    }

    const configuredBase = process.env.R2_PUBLIC_BASE_URL;

    if (!configuredBase) {
        return null;
    }

    try {
        const base = new URL(configuredBase);
        const candidate = new URL(value);

        if (
            base.protocol !== 'https:' ||
            base.pathname !== '/' ||
            base.username ||
            base.password ||
            base.search ||
            base.hash ||
            candidate.protocol !== 'https:' ||
            candidate.origin !== base.origin ||
            candidate.username ||
            candidate.password ||
            candidate.search ||
            candidate.hash
        ) {
            return null;
        }

        const key = candidate.pathname.slice(1);

        if (
            !PRODUCT_IMAGE_KEY.test(key) &&
            !CATALOGUE_JPEG_KEY.test(key)
        ) {
            return null;
        }

        if (value !== `${base.origin}/${key}`) {
            return null;
        }

        return key;

    } catch {
        return null;
    }
}

function isManagedR2ImageUrl(value) {
    return getManagedR2Key(value) !== null;
}

function isManagedCatalogueImageUrl(value) {
    const key = getManagedR2Key(value);

    return key !== null && CATALOGUE_JPEG_KEY.test(key);
}

module.exports = {
    getManagedR2Key,
    isManagedR2ImageUrl,
    isManagedCatalogueImageUrl,
};
