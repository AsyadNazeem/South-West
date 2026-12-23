'use strict';

const {
    normalizeBrand
} = require('./merchantIdentifierRules');

// Sources must be explicitly reviewed before activation.
// An approved hostname alone does not verify a product.

const SOURCE_REGISTRY = Object.freeze({
    ldnio: Object.freeze(['www.ldnio.com'])
});

function trustedSource(brand, value, registry = SOURCE_REGISTRY) {
    const key = normalizeBrand(brand);

    if (!Object.hasOwn(registry, key)) return null;

    const allowed = registry[key];

    if (!Array.isArray(allowed)) return null;

    try {
        const url = new URL(value);

        if (
            url.protocol !== 'https:' ||
            url.username ||
            url.password ||
            url.port ||
            url.hash
        ) {
            return null;
        }

        if (!allowed.includes(url.hostname)) {
            return null;
        }

        return url.href;
    } catch {
        return null;
    }
}

module.exports = {
    SOURCE_REGISTRY,
    trustedSource
};
