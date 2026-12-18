'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { UPLOAD_ROOT } = require('../utils/fileStorage');

const COMBO_IMAGE_ROOT = `${UPLOAD_ROOT}-combo-private`;
const imageKeyPattern = /^images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;

async function readComboImage(key) {
    if (!imageKeyPattern.test(key)) return null;
    const absolute = path.join(COMBO_IMAGE_ROOT, key);
    try {
        const [stats, canonical] = await Promise.all([fs.lstat(absolute), fs.realpath(absolute)]);
        if (!stats.isFile() || !canonical.startsWith(await fs.realpath(COMBO_IMAGE_ROOT) + path.sep)) return null;
        const { width, height, format } = await sharp(canonical).metadata();
        return format === 'webp' && width && height ? { path: canonical, width, height, bytes: stats.size } : null;
    } catch (error) {
        if (error.code && error.code !== 'ENOENT') throw error;
        return null;
    }
}

function validCoverDimensions(width, height) {
    return Number.isInteger(width) &&
        Number.isInteger(height) &&
        width >= 800 &&
        height >= 400 &&
        width === height * 2;
}

async function validateCoverImage(key) {
    const file = await readComboImage(key);
    return Boolean(file && validCoverDimensions(file.width, file.height));
}

async function removeUnreferencedComboImage(key) {
    if (!imageKeyPattern.test(key)) return { status: 'invalid_path' };
    try {
        // No request can attach an existing storage key. Check all combo image
        // records anyway, including archived offers, before unlinking.
        const { ComboOfferImage } = require('../models');
        if (await ComboOfferImage.count({ where: { storage_key: key } })) return { status: 'referenced' };
        const absolute = path.join(COMBO_IMAGE_ROOT, key);
        const directory = await fs.realpath(path.dirname(absolute));
        if (directory !== path.join(await fs.realpath(COMBO_IMAGE_ROOT), 'images')) return { status: 'invalid_path' };
        await fs.unlink(absolute);
        return { status: 'deleted' };
    } catch (error) {
        if (error.code === 'ENOENT') return { status: 'missing' };
        console.error('Combo image cleanup failed:', error.code || error.message);
        return { status: 'failed' };
    }
}

async function serializeComboImage(image) {
    const file = await readComboImage(image.storage_key);
    return {
        id: image.id, position: image.position, alt_text: image.alt_text,
        is_cover: image.position === 0,
        preview: file ? {
            url: `/api/admin/combo-offers/${image.combo_offer_id}/images/${image.id}/content`,
            content_type: 'image/webp', width: file.width, height: file.height, bytes: file.bytes
        } : null
    };
}

module.exports = {
    COMBO_IMAGE_ROOT,
    readComboImage,
    removeUnreferencedComboImage,
    serializeComboImage,
    validCoverDimensions,
    validateCoverImage
};
