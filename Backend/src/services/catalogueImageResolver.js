'use strict';

const {
    resolvePreparedMetaCatalogImage
} = require('./metaCatalogImages');

const {
    isCatalogueR2Enabled,
    resolveR2CatalogueImage
} = require('./catalogueR2Sync');

async function resolveCatalogueImage(source, options = {}) {
    if (isCatalogueR2Enabled()) {
        return resolveR2CatalogueImage(source, options);
    }

    return resolvePreparedMetaCatalogImage(source, options);
}

module.exports = {
    resolveCatalogueImage
};
