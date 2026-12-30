'use strict';

const {
    resolvePreparedMetaCatalogImage
} = require('./metaCatalogImages');

const {
    isMetaCatalogueR2Enabled,
    resolveR2CatalogueImage
} = require('./catalogueR2Sync');

async function resolveCatalogueImage(source, options = {}) {
    if (isMetaCatalogueR2Enabled()) {
        return resolveR2CatalogueImage(source, options);
    }

    return resolvePreparedMetaCatalogImage(source, options);
}

module.exports = {
    resolveCatalogueImage
};
