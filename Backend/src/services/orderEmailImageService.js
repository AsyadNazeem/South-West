'use strict';

const { ItemImage } = require('../models');
const { buildFileUrl } = require('../utils/fileStorage');

async function getOrderEmailImages(itemIds) {
    const images = new Map();

    const ids = [...new Set(
        itemIds.filter(id => id != null).map(String)
    )];

    if (!ids.length) return images;

    try {
        const rows = await ItemImage.findAll({
            where: {
                item_id: ids,
                is_active: true
            },
            order: [
                ['is_primary', 'DESC'],
                ['sort_order', 'ASC'],
                ['id', 'ASC']
            ]
        });

        for (const row of rows) {
            const key = String(row.item_id);

            if (images.has(key)) continue;

            let value = buildFileUrl(row.file_path);

            const emailImageBase =
                process.env.EMAIL_IMAGE_BASE_URL?.trim();

            if (value && emailImageBase) {
                try {
                    const source = new URL(
                        value,
                        emailImageBase
                    );

                    const base = new URL(emailImageBase);

                    if (base.protocol === 'https:' &&
                        !base.username &&
                        !base.password &&
                        source.pathname.startsWith('/uploads/')) {

                        value = new URL(
                            source.pathname,
                            base.origin
                        ).href;
                    }
                } catch {
                    // Retain the original URL.
                }
            }

            if (!value) continue;

            try {
                const url = new URL(value);

                if (url.protocol !== 'https:') continue;
                if (url.username || url.password) continue;

                images.set(key, url.href);
            } catch {
                // Skip invalid or relative image URLs.
            }
        }
    } catch (error) {
        console.warn(
            'Order email image lookup failed:',
            error.message
        );
    }

    return images;
}

module.exports = { getOrderEmailImages };
