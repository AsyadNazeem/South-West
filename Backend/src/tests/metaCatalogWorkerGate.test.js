'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    PRODUCTION_BACKEND_ROOT,
    metaCatalogImageWorkerEnabled,
    assertMetaCatalogWorkerConfiguration
} = require('../config/metaCatalogWorkerGate');

const uploadRoot =
    PRODUCTION_BACKEND_ROOT + '/src/uploads';

function createEnv(overrides = {}) {
    return {
        NODE_ENV: 'production',
        APP_ENV: 'production',
        DB_HOST: 'localhost',
        DB_PORT: '3306',
        DB_NAME: 'southwes_prod',
        DB_USER: 'southwes_app',
        META_CATALOG_IMAGE_WORKER_ENABLED: 'true',
        META_CATALOG_APPROVED_UPLOAD_ROOT: uploadRoot,
        ...overrides
    };
}

function createPaths(overrides = {}) {
    return {
        backendRoot: PRODUCTION_BACKEND_ROOT,
        workingDirectory: PRODUCTION_BACKEND_ROOT,
        ...overrides
    };
}

test('worker is disabled by default', () => {
    assert.equal(
        metaCatalogImageWorkerEnabled({}),
        false
    );
});

test('worker requires explicit enablement', () => {
    for (const value of ['false', '1', 'TRUE', 'yes']) {
        assert.equal(
            metaCatalogImageWorkerEnabled({
                META_CATALOG_IMAGE_WORKER_ENABLED: value
            }),
            false
        );
    }
});

test('accepts approved production configuration', () => {
    const result =
        assertMetaCatalogWorkerConfiguration(
            createEnv(),
            createPaths()
        );

    assert.equal(
        result.backendRoot,
        PRODUCTION_BACKEND_ROOT
    );

    assert.equal(result.uploadRoot, uploadRoot);
});

test('rejects disabled worker', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv({
                META_CATALOG_IMAGE_WORKER_ENABLED: 'false'
            }),
            createPaths()
        ),
        /META_CATALOG_IMAGE_WORKER_DISABLED/
    );
});

test('rejects staging environment', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv({ APP_ENV: 'staging' }),
            createPaths()
        ),
        /META_CATALOG_STAGING_WORKER_BLOCKED/
    );
});

test('rejects staging database', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv({ DB_NAME: 'southwes_staging' }),
            createPaths()
        ),
        /META_CATALOG_STAGING_WORKER_BLOCKED/
    );
});

test('rejects incorrect backend directory', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv(),
            createPaths({ backendRoot: '/tmp/backend' })
        ),
        /META_CATALOG_WORKER_PATH_MISMATCH/
    );
});

test('rejects incorrect working directory', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv(),
            createPaths({
                workingDirectory: '/tmp/backend'
            })
        ),
        /META_CATALOG_WORKER_PATH_MISMATCH/
    );
});

test('rejects development environment', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv({ NODE_ENV: 'development' }),
            createPaths()
        ),
        /META_CATALOG_DATABASE_CONFIGURATION_MISMATCH/
    );
});

test('rejects incorrect database identity', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv({ DB_NAME: 'south_west' }),
            createPaths()
        ),
        /META_CATALOG_DATABASE_CONFIGURATION_MISMATCH/
    );
});

test('rejects missing approved upload root', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv({
                META_CATALOG_APPROVED_UPLOAD_ROOT: undefined
            }),
            createPaths()
        ),
        /META_CATALOG_UPLOAD_ROOT_MISMATCH/
    );
});

test('rejects mismatched upload root', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv({ UPLOAD_ROOT: '/tmp/uploads' }),
            createPaths()
        ),
        /META_CATALOG_UPLOAD_ROOT_MISMATCH/
    );
});

test('accepts explicitly approved external storage', () => {
    const external =
        '/home/southwes/production-storage/uploads';

    const result =
        assertMetaCatalogWorkerConfiguration(
            createEnv({
                UPLOAD_ROOT: external,
                META_CATALOG_APPROVED_UPLOAD_ROOT: external
            }),
            createPaths()
        );

    assert.equal(result.uploadRoot, external);
});

test('rejects relative approved storage paths', () => {
    assert.throws(() =>
        assertMetaCatalogWorkerConfiguration(
            createEnv({
                UPLOAD_ROOT: 'uploads',
                META_CATALOG_APPROVED_UPLOAD_ROOT: 'uploads'
            }),
            createPaths()
        ),
        /META_CATALOG_UPLOAD_ROOT_MISMATCH/
    );
});
