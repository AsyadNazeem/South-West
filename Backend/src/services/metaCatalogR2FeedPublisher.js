'use strict';

const { createHash } = require('node:crypto');
const {
    S3Client,
    PutObjectCommand,
    GetObjectCommand
} = require('@aws-sdk/client-s3');

const OBJECT_KEY = 'feeds/meta-products.csv';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function getConfig(env = process.env) {
    const config = {
        endpoint: env.R2_ENDPOINT,
        accessKeyId: env.R2_ACCESS_KEY_ID,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY,
        bucket: env.R2_BUCKET_NAME
    };

    if (!config.endpoint || !config.accessKeyId || !config.secretAccessKey || !config.bucket) {
        throw new Error('META_CATALOG_MEDIA_R2_CONFIGURATION_INVALID');
    }

    let endpoint;
    try {
        endpoint = new URL(config.endpoint);
    } catch {
        throw new Error('META_CATALOG_MEDIA_R2_CONFIGURATION_INVALID');
    }

    if (endpoint.protocol !== 'https:') {
        throw new Error('META_CATALOG_MEDIA_R2_CONFIGURATION_INVALID');
    }

    return config;
}

async function bodyToBuffer(body) {
    if (!body) throw new Error('META_CATALOG_MEDIA_R2_VERIFY_FAILED');
    if (typeof body.transformToByteArray === 'function') {
        return Buffer.from(await body.transformToByteArray());
    }

    const chunks = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
}

async function publishMetaCatalogR2Feed(bytes, { env = process.env, client } = {}) {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
        throw new Error('META_CATALOG_MEDIA_R2_INVALID_CONTENT');
    }

    const config = getConfig(env);
    const s3 = client || new S3Client({
        maxAttempts: 2,
        region: 'auto',
        endpoint: config.endpoint,
        credentials: {
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey
        },
        forcePathStyle: true
    });

    try {
        await s3.send(new PutObjectCommand({
            Bucket: config.bucket,
            Key: OBJECT_KEY,
            Body: bytes,
            ContentType: 'text/csv; charset=utf-8',
            CacheControl: 'no-store, no-cache, must-revalidate, max-age=0'
        }));

        const response = await s3.send(new GetObjectCommand({
            Bucket: config.bucket,
            Key: OBJECT_KEY
        }));

        const readback = await bodyToBuffer(response.Body);
        const expectedSha256 = sha(bytes);
        const actualSha256 = sha(readback);

        if (actualSha256 !== expectedSha256 || readback.length !== bytes.length) {
            throw new Error('META_CATALOG_MEDIA_R2_VERIFY_FAILED');
        }

        return {
            objectKey: OBJECT_KEY,
            bytes: readback.length,
            sha256: actualSha256
        };
    } catch {
        throw new Error('META_CATALOG_MEDIA_R2_PUBLISH_FAILED');
    } finally {
        if (!client) s3.destroy();
    }
}

module.exports = { publishMetaCatalogR2Feed, getConfig, OBJECT_KEY };
