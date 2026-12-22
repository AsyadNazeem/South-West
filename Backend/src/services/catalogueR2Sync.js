'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const r2 = require('./r2StorageService');

const {
    UPLOAD_ROOT
} = require('../utils/fileStorage');

const {
    prepareMetaCatalogImage,
    resolvePreparedMetaCatalogImage
} = require('./metaCatalogImages');

const {
    isManagedCatalogueImageUrl
} = require('../utils/managedR2Image');

const KEY_PATTERN =
    /^meta-catalog\/images\/[a-f0-9]{64}\.jpg$/;

function isCatalogueR2Enabled() {
    return process.env.CATALOGUE_R2_ENABLED === 'true';
}

function isMetaCatalogueR2Enabled() {
    return process.env.META_CATALOGUE_R2_ENABLED === undefined
        ? isCatalogueR2Enabled()
        : process.env.META_CATALOGUE_R2_ENABLED === 'true';
}

function isMerchantCatalogueR2Enabled() {
    return process.env.MERCHANT_CATALOGUE_R2_ENABLED === undefined
        ? isCatalogueR2Enabled()
        : process.env.MERCHANT_CATALOGUE_R2_ENABLED === 'true';
}

const CACHE_TTL = 24 * 60 * 60 * 1000;

async function verificationReceipt(url, bytes) {
    const configured = process.env.CATALOGUE_R2_CACHE_DIR;
    if (!configured) return null;

    if (!path.isAbsolute(configured)) {
        throw new Error('Catalogue cache must be absolute');
    }

    await fs.mkdir(configured, {
        recursive: true,
        mode: 0o700
    });

    const directory = await fs.realpath(configured);
    const stat = await fs.lstat(configured);

    if (
        directory !== configured ||
        !stat.isDirectory() ||
        (stat.mode & 0o077) !== 0 ||
        stat.uid !== process.getuid()
    ) {
        throw new Error('Unsafe catalogue verification cache');
    }

    const identity = createHash('sha256')
        .update(url)
        .update('\\0')
        .update(bytes)
        .digest('hex');

    return path.join(directory, identity + '.json');
}

async function hasFreshReceipt(receipt) {
    if (!receipt) return false;

    try {
        const stat = await fs.lstat(receipt);
        const age = Date.now() - stat.mtimeMs;

        return stat.isFile() &&
            stat.uid === process.getuid() &&
            (stat.mode & 0o077) === 0 &&
            age >= 0 && age < CACHE_TTL;
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
}

async function saveReceipt(receipt) {
    if (!receipt) return;

    const temporary = receipt + '.' + randomUUID();

    try {
        await fs.writeFile(temporary, '{}', {
            flag: 'wx',
            mode: 0o600
        });
        await fs.rename(temporary, receipt);
    } finally {
        await fs.rm(temporary, { force: true });
    }
}

function validatePreparedResult(result) {
    if (
        !result ||
        typeof result.relative !== 'string' ||
        !KEY_PATTERN.test(result.relative) ||
        !Number.isSafeInteger(result.bytes) ||
        result.bytes <= 0
    ) {
        throw new Error('Invalid prepared catalogue image');
    }

    return result;
}

async function resolvePreparedFile(relative, uploadRoot) {
    if (!KEY_PATTERN.test(relative)) {
        throw new Error('Invalid catalogue image path');
    }

    const root = await fs.realpath(uploadRoot);
    const expected = path.join(root, relative);
    const actual = await fs.realpath(expected);

    if (
        actual !== expected ||
        !actual.startsWith(root + path.sep)
    ) {
        throw new Error('Unsafe catalogue image path');
    }

    const stat = await fs.lstat(actual);

    if (
        !stat.isFile() ||
        stat.size <= 0 ||
        stat.size > 8 * 1024 * 1024
    ) {
        throw new Error('Invalid catalogue image file');
    }

    return actual;
}

async function verifyPublicImage(url, expectedBytes) {
    if (!isManagedCatalogueImageUrl(url)) {
        throw new Error('Untrusted catalogue CDN URL');
    }

    const response = await fetch(url, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
    });

    try {
        if (!response.ok) {
            throw new Error(
                `Catalogue CDN returned HTTP ${response.status}`
            );
        }

        const contentType =
            response.headers.get('content-type') || '';

        if (
            contentType.split(';')[0].trim().toLowerCase()
                !== 'image/jpeg'
        ) {
            throw new Error('Invalid catalogue CDN MIME type');
        }

        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;

        try {
            while (true) {
                const { done, value } = await reader.read();

                if (done) break;

                size += value.byteLength;

                if (size > expectedBytes.length) {
                    throw new Error('Unexpected CDN image size');
                }

                chunks.push(Buffer.from(value));
            }
        } finally {
            await reader.cancel().catch(() => {});
        }

        const actual = Buffer.concat(chunks);

        if (!actual.equals(expectedBytes)) {
            throw new Error('Catalogue CDN image mismatch');
        }

        return true;
    } finally {
        if (!response.bodyUsed) {
            await response.body?.cancel().catch(() => {});
        }
    }
}

function createCatalogueSynchronizer({
    storage = r2,
    prepareImage = prepareMetaCatalogImage,
    verifyImage = verifyPublicImage,
    uploadRoot = UPLOAD_ROOT
} = {}) {
    const completed = new Map();
    const pending = new Map();

    async function syncPrepared(prepared) {
        validatePreparedResult(prepared);

        const key = prepared.relative;

        if (completed.has(key)) {
            return {
                ...completed.get(key),
                uploaded: false,
                reused: true
            };
        }

        if (pending.has(key)) {
            const result = await pending.get(key);

            return {
                ...result,
                uploaded: false,
                reused: true
            };
        }

        const operation = (async () => {
            const absolute = await resolvePreparedFile(
                key,
                uploadRoot
            );

            const bytes = await fs.readFile(absolute);

            if (bytes.length !== prepared.bytes) {
                throw new Error(
                    'Prepared image changed before synchronization'
                );
            }

            const url = storage.buildPublicUrl(key);

            if (!isManagedCatalogueImageUrl(url)) {
                throw new Error('Invalid catalogue CDN URL');
            }

            const receipt = await verificationReceipt(url, bytes);
            let exists = true;

            if (!await hasFreshReceipt(receipt)) {
                exists = await storage.objectExists(key);

                if (!exists) {
                    await storage.uploadImage(key, absolute);
                }

                await verifyImage(url, bytes);
                await saveReceipt(receipt);
            }

            const result = {
                key,
                url,
                relative: key,
                bytes: bytes.length,
                uploaded: !exists,
                reused: exists
            };

            completed.set(key, result);

            return result;
        })();

        pending.set(key, operation);

        try {
            return await operation;
        } finally {
            pending.delete(key);
        }
    }

    async function syncSource(source) {
        const prepared = await prepareImage(source, {
            uploadRoot
        });

        return syncPrepared(prepared);
    }

    return {
        syncPrepared,
        syncSource
    };
}

async function syncCatalogueSources(
    sources,
    {
        synchronizer = createCatalogueSynchronizer(),
        onProgress = () => {}
    } = {}
) {
    if (!Array.isArray(sources)) {
        throw new TypeError('Catalogue sources must be an array');
    }

    const unique = [...new Set(sources)];

    const stats = {
        total: unique.length,
        processed: 0,
        uploaded: 0,
        reused: 0,
        failed: 0
    };

    const failures = [];
    const images = [];

    for (const source of unique) {
        try {
            const result =
                await synchronizer.syncSource(source);

            if (result.uploaded) {
                stats.uploaded++;
            } else {
                stats.reused++;
            }

            images.push({
                source,
                ...result
            });
        } catch (error) {
            stats.failed++;

            failures.push({
                source,
                error: error.message
            });
        }

        stats.processed++;

        await onProgress({ ...stats });
    }

    return {
        success: stats.failed === 0,
        ...stats,
        images,
        failures
    };
}

async function resolveR2CatalogueImage(
    source,
    {
        uploadRoot = UPLOAD_ROOT,
        storage = r2
    } = {}
) {
    const prepared = validatePreparedResult(
        await resolvePreparedMetaCatalogImage(source, {
            uploadRoot
        })
    );

    const url = storage.buildPublicUrl(prepared.relative);

    if (!isManagedCatalogueImageUrl(url)) {
        throw new Error('Invalid catalogue CDN URL');
    }

    const absolute = await resolvePreparedFile(
        prepared.relative,
        uploadRoot
    );

    const expectedBytes = await fs.readFile(absolute);

    const receipt = await verificationReceipt(url, expectedBytes);

    if (!await hasFreshReceipt(receipt)) {
        if (!await storage.objectExists(prepared.relative)) {
            throw new Error('Catalogue image not synchronized');
        }

        await verifyPublicImage(url, expectedBytes);
        await saveReceipt(receipt);
    }

    return {
        ...prepared,
        url
    };
}

module.exports = {
    isCatalogueR2Enabled,
    isMetaCatalogueR2Enabled,
    isMerchantCatalogueR2Enabled,
    validatePreparedResult,
    resolvePreparedFile,
    verifyPublicImage,
    createCatalogueSynchronizer,
    syncCatalogueSources,
    resolveR2CatalogueImage
};
