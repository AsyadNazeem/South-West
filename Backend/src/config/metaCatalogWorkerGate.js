'use strict';

const path = require('node:path');

const {
    requiresStagingProtection
} = require('./stagingEnvironment');

const {
    productionDatabaseConfigured
} = require('./payableLiveDatabaseIdentity');

const PRODUCTION_BACKEND_ROOT =
    '/home/southwes/southwest-backend';

function metaCatalogImageWorkerEnabled(
    env = process.env
) {
    return (
        env.META_CATALOG_IMAGE_WORKER_ENABLED
            === 'true'
    );
}

function assertMetaCatalogWorkerConfiguration(
    env = process.env,
    {
        backendRoot = path.resolve(__dirname, '../..'),
        workingDirectory = process.cwd()
    } = {}
) {
    if (
        requiresStagingProtection(env, backendRoot)
    ) {
        throw new Error(
            'META_CATALOG_STAGING_WORKER_BLOCKED'
        );
    }

    if (!metaCatalogImageWorkerEnabled(env)) {
        throw new Error(
            'META_CATALOG_IMAGE_WORKER_DISABLED'
        );
    }

    if (
        backendRoot !== PRODUCTION_BACKEND_ROOT ||
        workingDirectory !== PRODUCTION_BACKEND_ROOT
    ) {
        throw new Error(
            'META_CATALOG_WORKER_PATH_MISMATCH'
        );
    }

    if (!productionDatabaseConfigured(env)) {
        throw new Error(
            'META_CATALOG_DATABASE_CONFIGURATION_MISMATCH'
        );
    }

    const uploadRoot = env.UPLOAD_ROOT ||
        path.join(
            PRODUCTION_BACKEND_ROOT,
            'src/uploads'
        );

    const approvedRoot =
        env.META_CATALOG_APPROVED_UPLOAD_ROOT;

    if (
        !approvedRoot ||
        !path.isAbsolute(approvedRoot) ||
        path.normalize(approvedRoot) !== approvedRoot ||
        uploadRoot !== approvedRoot
    ) {
        throw new Error(
            'META_CATALOG_UPLOAD_ROOT_MISMATCH'
        );
    }

    return {
        backendRoot,
        uploadRoot
    };
}

module.exports = {
    PRODUCTION_BACKEND_ROOT,
    metaCatalogImageWorkerEnabled,
    assertMetaCatalogWorkerConfiguration
};
