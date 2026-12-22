'use strict';

const {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand,
} = require('@aws-sdk/client-s3');

const fs = require('node:fs/promises');
const sharp = require('sharp');

const CATALOGUE_JPEG_KEY =
    /^meta-catalog\/images\/[a-f0-9]{64}\.jpg$/;

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

let client;

function isR2Enabled() {
    return process.env.CATALOGUE_STORAGE_DRIVER === 'r2';
}

function getR2Config() {
    const config = {
        endpoint: process.env.R2_ENDPOINT,
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
        bucket: process.env.R2_BUCKET_NAME,
        publicBaseUrl: process.env.R2_PUBLIC_BASE_URL,
    };

    for (const [key, value] of Object.entries(config)) {
        if (!value || !value.trim()) {
            throw new Error(`Missing R2 configuration: ${key}`);
        }
    }

    for (const value of [config.endpoint, config.publicBaseUrl]) {
        if (new URL(value).protocol !== 'https:') {
            throw new Error('R2 URLs must use HTTPS');
        }
    }

    return config;
}

function getClient() {
    if (!client) {
        const config = getR2Config();

        client = new S3Client({
            maxAttempts: 2,
            region: 'auto',
            endpoint: config.endpoint,
            credentials: {
                accessKeyId: config.accessKeyId,
                secretAccessKey: config.secretAccessKey,
            },
            forcePathStyle: true,
        });
    }

    return client;
}

function validateKey(key) {
    const pattern = /^items\/images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-(?:320|640|1200))?\.webp$/;

    if (
        typeof key !== 'string' ||
        (!pattern.test(key) && !CATALOGUE_JPEG_KEY.test(key))
    ) {
        throw new Error('Invalid R2 catalogue object key');
    }

    return key;
}

function buildPublicUrl(key) {
    validateKey(key);

    const base = getR2Config().publicBaseUrl.replace(/\/+$/, '');

    return `${base}/${key}`;
}

async function uploadImage(key, localPath) {
    validateKey(key);

    const stat = await fs.lstat(localPath);

    if (
        !stat.isFile() ||
        stat.size <= 0 ||
        stat.size > MAX_IMAGE_BYTES
    ) {
        throw new Error('Invalid R2 image file size');
    }

    const body = await fs.readFile(localPath);

    if (
        !body.length ||
        body.length > MAX_IMAGE_BYTES
    ) {
        throw new Error('Invalid R2 image buffer size');
    }

    const isJpeg = CATALOGUE_JPEG_KEY.test(key);
    const expectedFormat = isJpeg ? 'jpeg' : 'webp';

    const metadata = await sharp(body, {
        limitInputPixels: 40000000,
        failOn: 'error'
    }).metadata();

    if (
        metadata.format !== expectedFormat ||
        !metadata.width ||
        !metadata.height ||
        (metadata.pages || 1) > 1
    ) {
        throw new Error('Invalid R2 image format');
    }

    if (
        isJpeg &&
        (
            metadata.width > 1024 ||
            metadata.height > 1024 ||
            metadata.hasAlpha
        )
    ) {
        throw new Error('Invalid catalogue JPEG dimensions');
    }

    const contentType = isJpeg
        ? 'image/jpeg'
        : 'image/webp';

    await getClient().send(new PutObjectCommand({
        Bucket: getR2Config().bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=3600',
    }), { abortSignal: AbortSignal.timeout(30000) });

    return {
        key,
        url: buildPublicUrl(key),
        bytes: body.length,
        contentType,
    };
}

function isMissingObject(error) {
    return error?.$metadata?.httpStatusCode === 404;
}

async function objectExists(key) {
    validateKey(key);

    try {
        await getClient().send(new HeadObjectCommand({
            Bucket: getR2Config().bucket,
            Key: key,
        }), { abortSignal: AbortSignal.timeout(10000) });

        return true;
    } catch (error) {
        if (isMissingObject(error)) return false;
        throw error;
    }
}

async function readImage(key) {
    validateKey(key);

    const response = await getClient().send(
        new GetObjectCommand({
            Bucket: getR2Config().bucket,
            Key: key,
        }), { abortSignal: AbortSignal.timeout(30000) }
    );

    return Buffer.from(
        await response.Body.transformToByteArray()
    );
}

async function deleteImage(key) {
    validateKey(key);

    await getClient().send(new DeleteObjectCommand({
        Bucket: getR2Config().bucket,
        Key: key,
    }), { abortSignal: AbortSignal.timeout(10000) });

    return { status: 'deleted' };
}

module.exports = {
    isR2Enabled,
    validateKey,
    buildPublicUrl,
    uploadImage,
    objectExists,
    readImage,
    deleteImage,
};
