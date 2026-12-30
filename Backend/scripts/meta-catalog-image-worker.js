'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const PRODUCTION_ROOT =
    '/home/southwes/southwest-backend';

async function main(args = process.argv.slice(2)) {
    const writeReview = args[1] === '--private-review';
    const dryRun = args[0] === '--media-dry-run' && (args.length === 1 || (args.length === 2 && writeReview));
    if (args.length && !dryRun) throw new Error('META_CATALOG_UNRECOGNIZED_ARGUMENTS');
    const started = Date.now();

    const root = await fs.realpath(
        path.resolve(__dirname, '..')
    );

    const cwd = await fs.realpath(process.cwd());

    if (
        root !== PRODUCTION_ROOT ||
        cwd !== PRODUCTION_ROOT
    ) {
        throw new Error(
            'META_CATALOG_WORKER_PATH_MISMATCH'
        );
    }

    const {
        requiresStagingProtection
    } = require('../src/config/stagingEnvironment');

    if (requiresStagingProtection(process.env, root)) {
        throw new Error(
            'META_CATALOG_STAGING_WORKER_BLOCKED'
        );
    }

    const loaded = require('dotenv').config({
        path: path.join(root, '.env'),
        override: true,
        quiet: true
    });

    if (loaded.error) {
        throw new Error(
            'META_CATALOG_ENVIRONMENT_LOAD_FAILED'
        );
    }

    const {
        metaCatalogImageWorkerEnabled,
        assertMetaCatalogWorkerConfiguration
    } = require('../src/config/metaCatalogWorkerGate');

    if (requiresStagingProtection(process.env, root)) {
        throw new Error(
            'META_CATALOG_STAGING_WORKER_BLOCKED'
        );
    }

    if (!metaCatalogImageWorkerEnabled()) {
        console.log('[meta-catalog] Worker disabled');
        return;
    }

    const config =
        assertMetaCatalogWorkerConfiguration(
            process.env,
            {
                backendRoot: root,
                workingDirectory: cwd
            }
        );

    const {
        UPLOAD_ROOT
    } = require('../src/utils/fileStorage');

    const actualUploadRoot =
        await fs.realpath(UPLOAD_ROOT);

    if (
        actualUploadRoot !==
        '/home/southwes/southwest-storage/uploads'
    ) {
        throw new Error(
            'META_CATALOG_PRODUCTION_STORAGE_MISMATCH'
        );
    }

    for (const relative of [
        'meta-catalog',
        'meta-catalog/images'
    ]) {
        const directory = path.join(
            actualUploadRoot, relative
        );

        try {
            const stat = await fs.lstat(directory);

            if (
                !stat.isDirectory() ||
                stat.isSymbolicLink()
            ) {
                throw new Error(
                    'META_CATALOG_UNSAFE_DIRECTORY'
                );
            }
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }


    if (
        UPLOAD_ROOT !== config.uploadRoot ||
        actualUploadRoot !== config.uploadRoot
    ) {
        throw new Error(
            'META_CATALOG_FILESYSTEM_IDENTITY_MISMATCH'
        );
    }

    const sourceDirectory = path.join(
        actualUploadRoot,
        'items/images'
    );

    if (
        await fs.realpath(sourceDirectory)
            !== sourceDirectory ||
        !(await fs.stat(sourceDirectory)).isDirectory()
    ) {
        throw new Error(
            'META_CATALOG_SOURCE_DIRECTORY_MISMATCH'
        );
    }

    const {
        verifyPayableLiveDatabaseIdentity
    } = require(
        '../src/config/payableLiveDatabaseIdentity'
    );

    const {
        metaCatalog
    } = require('../src/services/metaCatalog');

    const {
        prepareMetaCatalogImages
    } = require(
        '../src/services/metaCatalogImagePreparation'
    );

    const {
        createCatalogueImagePreparer
    } = require('../src/services/catalogueImagePreparation');

    const {
        resolveCatalogueImage
    } = require('../src/services/catalogueImageResolver');

    const {
        publishMetaCatalogFeed
    } = require('../src/services/metaCatalogStaticFeed');

    const { acquireCatalogLock } = require('../src/services/metaCatalogLock');
    const release = await acquireCatalogLock(path.join(root, '.meta-catalog-worker.lock'));
    let sequelize;
    try {
        ({ sequelize } = require('../src/models'));
        sequelize.options.logging = false;

        await verifyPayableLiveDatabaseIdentity(
            sequelize
        );

        const rows = await metaCatalog();
        const { mediaFeedConfig, publishMediaFeed } = require('../src/services/metaCatalogMediaFeed');
        const mediaConfig = mediaFeedConfig();
        const publishMedia = () => publishMediaFeed(mediaConfig, {
            rows, dryRun, writeReview,
            resolveImage: url => resolveCatalogueImage(url, {
                uploadRoot: actualUploadRoot
            })
        });

        if (dryRun) {
            console.log(JSON.stringify({ event: 'meta_catalog_media_feed', ...await publishMedia() }));
            return;
        }

        const result = await prepareMetaCatalogImages(
            rows,
            {
                prepareImage: createCatalogueImagePreparer({
                    uploadRoot: actualUploadRoot
                })
            }
        );

        console.log(JSON.stringify({
            event: 'meta_catalog_image_preparation',
            timestamp: new Date().toISOString(),
            success: result.success,
            variants: result.productVariants,
            sources: result.uniqueSources,
            created: result.created,
            reused: result.reused,
            failed: result.failed,
            unique_outputs: result.uniqueOutputs,
            output_bytes: result.outputBytes,
            elapsed_ms: Date.now() - started
        }));

        let mediaFailure;
        if (mediaConfig.enabled) {
            try {
                console.log(JSON.stringify({ event: 'meta_catalog_media_feed', ...await publishMedia() }));
            } catch (error) {
                // A media destination failure must not stop the existing managed feeds.
                mediaFailure = error;
            }
        }

        if (!result.success) {
            throw new Error(
                'META_CATALOG_IMAGE_PREPARATION_FAILED'
            );
        }

        const feed = await publishMetaCatalogFeed(
            rows,
            {
                uploadRoot: actualUploadRoot
            }
        );

        console.log(JSON.stringify({
            event: 'meta_catalog_feed_published',
            timestamp: new Date().toISOString(),
            success: true,
            variants: feed.products,
            bytes: feed.bytes,
            sha256: feed.sha256
        }));


        const {
            publishDirectMetaCatalogFeed
        } = require('../src/services/metaCatalogDirectFeed');

        const direct = await publishDirectMetaCatalogFeed({
            source: path.join(
                actualUploadRoot,
                'meta-catalog/products.csv'
            ),
            directory: '/home/southwes/public_html/api/feeds',
            expectedSha256: feed.sha256
        });

        console.log(JSON.stringify({
            event: 'meta_catalog_direct_feed_published',
            timestamp: new Date().toISOString(),
            success: true,
            bytes: direct.bytes,
            sha256: direct.sha256,
            expiry: direct.deadline
        }));

        if (mediaFailure) throw mediaFailure;

    } finally {
        try {
            await sequelize?.close();
        } finally {
            await release();
        }
    }
}

if (require.main === module) {
    main().catch(error => {
        const code = error.message === 'PUBLISHER_LOCK_UNAVAILABLE' ||
            /^META_CATALOG_[A-Z_]+$/.test(error.message)
            ? error.message : 'META_CATALOG_WORKER_FAILED';
        console.error(JSON.stringify({ event: 'meta_catalog_worker_failed', code }));

        process.exitCode = 1;
    });
}

module.exports = { main };
