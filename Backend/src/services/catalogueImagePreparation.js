'use strict';

const {
    prepareMetaCatalogImage
} = require('./metaCatalogImages');

const {
    isCatalogueR2Enabled,
    createCatalogueSynchronizer
} = require('./catalogueR2Sync');

function createCatalogueImagePreparer(options = {}) {
    if (!isCatalogueR2Enabled()) {
        return source => prepareMetaCatalogImage(
            source,
            options
        );
    }

    const synchronizer =
        createCatalogueSynchronizer(options);

    return async function prepareCatalogueImage(source) {
        const result =
            await synchronizer.syncSource(source);

        return {
            ...result,
            created: result.uploaded
        };
    };
}

module.exports = {
    createCatalogueImagePreparer
};
