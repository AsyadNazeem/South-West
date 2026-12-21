'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');

const {
    UPLOAD_ROOT
} = require('../utils/fileStorage');

const META_IMAGE_DIRECTORY = 'meta-catalog/images';

const META_IMAGE_BASE_URL =
    'https://api.southwest.lk/uploads/';

const IMAGE_SIZE = 1024;
const JPEG_QUALITY = 85;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_BYTES = 32 * 1024 * 1024;

const TRANSFORM_VERSION =
    'meta-jpeg-v1-1024-q85-white';

function resolveRelativeImagePath(value) {
    const url = new URL(value);

    if (
        url.origin !== 'https://api.southwest.lk' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !url.pathname.startsWith('/uploads/items/images/')
    ) {
        throw new Error('Invalid catalog source image URL');
    }

    const relative = decodeURIComponent(
        url.pathname.slice('/uploads/'.length)
    );

    if (
        !/^items\/images\/[^/\\]+[.](webp|jpe?g|png)$/i
            .test(relative) ||
        relative.includes('\0')
    ) {
        throw new Error('Invalid catalog source image path');
    }

    return relative;
}

async function resolveSourceImage(value, uploadRoot) {
    const relative = resolveRelativeImagePath(value);

    const root = await fs.realpath(uploadRoot);

    const absolute = await fs.realpath(
        path.resolve(root, relative)
    );

    if (!absolute.startsWith(root + path.sep)) {
        throw new Error('Unsafe catalog image path');
    }

    const stat = await fs.stat(absolute);

    if (
        !stat.isFile() ||
        stat.size <= 0 ||
        stat.size > MAX_INPUT_BYTES
    ) {
        throw new Error('Invalid catalog source image size');
    }

    return { root, absolute, relative };
}

async function readSourceImage(value, uploadRoot) {
    const source = await resolveSourceImage(
        value,
        uploadRoot
    );

    const buffer = await fs.readFile(source.absolute);

    if (
        !buffer.length ||
        buffer.length > MAX_INPUT_BYTES
    ) {
        throw new Error('Invalid catalog image buffer');
    }

    const hash = crypto.createHash('sha256')
        .update(TRANSFORM_VERSION)
        .update('\0')
        .update(buffer)
        .digest('hex');

    return {
        ...source,
        buffer,
        hash,
        filename: `${hash}.jpg`
    };
}

async function validatePreparedImage(absolute) {
    try {
        const stat = await fs.lstat(absolute);

        if (
            !stat.isFile() ||
            stat.size <= 0 ||
            stat.size > MAX_OUTPUT_BYTES
        ) {
            return false;
        }

        const metadata = await sharp(absolute, {
            limitInputPixels: 40000000
        }).metadata();

        return (
            metadata.format === 'jpeg' &&
            metadata.width > 0 &&
            metadata.height > 0 &&
            metadata.width <= IMAGE_SIZE &&
            metadata.height <= IMAGE_SIZE &&
            !metadata.hasAlpha
        );

    } catch (error) {
        if (error.code === 'ENOENT') {
            return false;
        }

        throw error;
    }
}

async function resolvePreparedMetaCatalogImage(
    value,
    { uploadRoot = UPLOAD_ROOT } = {}
) {
    const source = await readSourceImage(
        value,
        uploadRoot
    );

    const directory = path.join(
        source.root,
        META_IMAGE_DIRECTORY
    );

    const actualDirectory = await fs.realpath(directory);

    if (actualDirectory !== directory) {
        throw new Error('Unsafe Meta image directory');
    }

    const absolute = path.join(
        directory,
        source.filename
    );

    if (!await validatePreparedImage(absolute)) {
        throw new Error('Prepared Meta JPEG unavailable');
    }

    const relative =
        `${META_IMAGE_DIRECTORY}/${source.filename}`;

    return {
        url: META_IMAGE_BASE_URL + relative,
        relative,
        bytes: (await fs.stat(absolute)).size
    };
}

async function prepareMetaCatalogImage(
    value,
    { uploadRoot = UPLOAD_ROOT } = {}
) {
    const source = await readSourceImage(
        value,
        uploadRoot
    );

    const directory = path.join(
        source.root,
        META_IMAGE_DIRECTORY
    );

    await fs.mkdir(directory, { recursive: true });

    const actualDirectory = await fs.realpath(directory);

    if (actualDirectory !== directory) {
        throw new Error('Unsafe Meta image directory');
    }

    const absolute = path.join(
        directory,
        source.filename
    );

    const relative =
        `${META_IMAGE_DIRECTORY}/${source.filename}`;

    const url = META_IMAGE_BASE_URL + relative;

    if (await validatePreparedImage(absolute)) {
        return {
            url,
            relative,
            created: false,
            bytes: (await fs.stat(absolute)).size
        };
    }

    const input = sharp(source.buffer, {
        limitInputPixels: 40000000,
        failOn: 'error'
    });

    const metadata = await input.metadata();

    if (
        !['webp', 'jpeg', 'png'].includes(metadata.format) ||
        (metadata.pages || 1) > 1
    ) {
        throw new Error('Unsupported catalog image format');
    }

    const output = await input
        .rotate()
        .flatten({ background: '#ffffff' })
        .resize({
            width: IMAGE_SIZE,
            height: IMAGE_SIZE,
            fit: 'inside',
            withoutEnlargement: true
        })
        .jpeg({
            quality: JPEG_QUALITY,
            mozjpeg: true
        })
        .toBuffer();

    if (
        !output.length ||
        output.length > MAX_OUTPUT_BYTES
    ) {
        throw new Error('Invalid Meta JPEG output size');
    }

    const temporary = path.join(
        directory,
        `.${crypto.randomUUID()}.tmp`
    );

    try {
        await fs.writeFile(temporary, output, {
            flag: 'wx',
            mode: 0o644
        });

        if (!await validatePreparedImage(temporary)) {
            throw new Error('Invalid prepared Meta JPEG');
        }

        let created = true;

        try {
            await fs.link(temporary, absolute);
        } catch (error) {
            if (
                error.code !== 'EEXIST' ||
                !await validatePreparedImage(absolute)
            ) {
                throw error;
            }

            created = false;
        }

        return {
            url,
            relative,
            created,
            bytes: (await fs.stat(absolute)).size
        };

    } finally {
        await fs.unlink(temporary).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        });
    }
}

module.exports = {
    META_IMAGE_DIRECTORY,
    IMAGE_SIZE,
    JPEG_QUALITY,
    resolveRelativeImagePath,
    resolvePreparedMetaCatalogImage,
    prepareMetaCatalogImage
};
