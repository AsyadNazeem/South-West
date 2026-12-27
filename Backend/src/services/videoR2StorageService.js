'use strict';

const {
    S3Client,
    PutObjectCommand,
    DeleteObjectCommand,
} = require('@aws-sdk/client-s3');

const fs = require('node:fs/promises');

const MAX_VIDEO_BYTES = 15 * 1024 * 1024;
const VIDEO_KEY_PATTERN =
    /^items\/videos\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:webm|mp4|mov)$/;

const ALLOWED_TYPES = new Set([
    'video/webm',
    'video/mp4',
    'video/quicktime',
]);

let client;

function isVideoR2Enabled() {
    return String(process.env.VIDEO_STORAGE_DRIVER || 'local')
        .trim()
        .toLowerCase() === 'r2';
}

function validateVideoKey(key) {
    if (typeof key !== 'string' || !VIDEO_KEY_PATTERN.test(key)) {
        throw new Error('Invalid R2 video object key');
    }

    return key;
}

function getConfig() {
    const config = {
        endpoint: process.env.R2_ENDPOINT,
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
        bucket: process.env.R2_BUCKET_NAME,
        publicBaseUrl: process.env.R2_PUBLIC_BASE_URL,
    };

    for (const [name, value] of Object.entries(config)) {
        if (typeof value !== 'string' || !value.trim()) {
            throw new Error(`Missing R2 configuration: ${name}`);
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
        const config = getConfig();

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

function buildVideoPublicUrl(key) {
    validateVideoKey(key);

    const base = getConfig().publicBaseUrl.replace(/\/+$/, '');
    return `${base}/${key}`;
}

async function uploadVideo(key, localPath, contentType) {
    validateVideoKey(key);

    if (!ALLOWED_TYPES.has(contentType)) {
        throw new Error('Unsupported R2 video content type');
    }

    const stat = await fs.lstat(localPath);

    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_VIDEO_BYTES) {
        throw new Error('Invalid R2 video file size');
    }

    const body = await fs.readFile(localPath);

    if (!body.length || body.length > MAX_VIDEO_BYTES) {
        throw new Error('Invalid R2 video buffer size');
    }

    const config = getConfig();

    await getClient().send(new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: 'public, max-age=3600',
    }), {
        abortSignal: AbortSignal.timeout(30000),
    });

    return {
        key,
        url: buildVideoPublicUrl(key),
        bytes: body.length,
        contentType,
    };
}

async function deleteVideo(key) {
    validateVideoKey(key);

    const config = getConfig();

    await getClient().send(new DeleteObjectCommand({
        Bucket: config.bucket,
        Key: key,
    }), {
        abortSignal: AbortSignal.timeout(10000),
    });

    return { status: 'deleted' };
}

module.exports = {
    isVideoR2Enabled,
    validateVideoKey,
    buildVideoPublicUrl,
    uploadVideo,
    deleteVideo,
};
