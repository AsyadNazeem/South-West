'use strict';

const { Op, QueryTypes } = require('sequelize');
const db = require('../models');

const {
    availableStockSql,
    withStockAvailabilitySql
} = require('./stockAvailability');

const {
    resolveCatalogOffers
} = require('./customerPricingService');

const campaignService = require('./discountCampaignService');

const {
    isValidUploadedImagePath
} = require('../utils/fileStorage');

const { merchantText } = require('./merchantContent');
const { catalogId } = require('../utils/catalogId');

const STOREFRONT_URL = 'https://southwest.lk';
const IMAGE_BASE_URL = 'https://api.southwest.lk/uploads/';

function formatPrice(value) {
    const amount = Number(value);

    if (!Number.isFinite(amount) || amount <= 0) {
        return null;
    }

    return `${amount.toFixed(2)} LKR`;
}

function buildImageUrl(filePath) {
    const relative = filePath.replace(/^\/?(?:uploads\/)?/, '');

    return IMAGE_BASE_URL +
        relative.split('/').map(encodeURIComponent).join('/');
}

function formatSalePeriod(campaign) {
    if (!campaign?.start_date || !campaign?.end_date) {
        return '';
    }

    const start = new Date(campaign.start_date);
    const end = new Date(campaign.end_date);

    if (
        !Number.isFinite(start.getTime()) ||
        !Number.isFinite(end.getTime()) ||
        end <= start
    ) {
        return '';
    }

    return `${start.toISOString()}/${end.toISOString()}`;
}

function evaluateMetaProduct(row) {
    const {
        item,
        variant,
        price,
        brand,
        images,
        stock,
        groupSize,
        campaign,
        videoUrl = ''
    } = row;

    const id = `sw-v-${variant.id}`;
    const reasons = [];

    if (!Number(item.is_active)) {
        reasons.push('INACTIVE_PRODUCT');
    }

    if (!Number(variant.is_active)) {
        reasons.push('INACTIVE_VARIANT');
    }

    if (
        !catalogId(variant.id) ||
        !variant.variant_sku?.trim() ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug) ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.public_id)
    ) {
        reasons.push('INVALID_PRODUCT_URL');
    }

    const originalPrice = formatPrice(price?.original_price);
    const finalPrice = formatPrice(price?.final_price);

    if (
        !originalPrice ||
        !finalPrice ||
        price?.currency !== 'LKR' ||
        price?.payment_method !== 'cash' ||
        Number(price.final_price) > Number(price.original_price)
    ) {
        reasons.push('INVALID_PRICE');
    }

    if (!images.length) {
        reasons.push('MISSING_VALID_IMAGE');
    }

    const condition = String(item.condition || '').toLowerCase();

    if (!['new', 'used', 'refurbished'].includes(condition)) {
        reasons.push('INVALID_CONDITION');
    }

    const title = merchantText(
        [
            item.item_name,
            groupSize > 1 ? variant.variant_name : null
        ].filter(Boolean).join(' - '),
        150
    );

    const description = merchantText(item.description, 5000);
    const brandName = merchantText(brand || '', 100);

    if (!title || !description) {
        reasons.push('MISSING_PRODUCT_CONTENT');
    }

    if (!Number.isFinite(stock) || stock < 0) {
        reasons.push('INVALID_STOCK');
    }

    if (reasons.length) {
        return { id, reasons, product: null };
    }

    const discounted =
        Number(price.final_price) < Number(price.original_price);

    const product = {
        id,
        title,
        description,
        availability: stock > 0 ? 'in stock' : 'out of stock',
        condition,
        price: originalPrice,

        link:
            `${STOREFRONT_URL}/product/` +
            `${item.slug}-${item.public_id}?variant=${variant.id}`,

        image_link: images[0],
        brand: brandName,

        sale_price: discounted ? finalPrice : '',

        sale_price_effective_date:
            discounted ? formatSalePeriod(campaign) : '',

        item_group_id:
            groupSize > 1 ? `sw-p-${item.public_id}` : '',

        additional_image_link:
            images.slice(1, 11).join(','),

        'video[0].url': videoUrl || ''
    };

    return {
        id,
        reasons: [],
        product
    };
}

async function metaCatalog() {
    const now = new Date();

    return db.sequelize.transaction({
        readOnly: true,
        isolationLevel: 'REPEATABLE READ'
    }, async transaction => {

        const options = {
            transaction,
            raw: true
        };

        const [
            items,
            variants,
            brands,
            images,
            videoRecords,
            stockRows
        ] = await Promise.all([

            db.Item.findAll({
                ...options,
                order: [['id', 'ASC']]
            }),

            db.ItemVariant.findAll({
                ...options,
                order: [['id', 'ASC']]
            }),

            db.Brand.findAll({
                ...options,
                where: { is_active: true }
            }),

            db.ItemImage.findAll({
                ...options,
                where: { is_active: true },
                order: [
                    ['is_primary', 'DESC'],
                    ['sort_order', 'ASC'],
                    ['id', 'ASC']
                ]
            }),

            db.ItemVideo.findAll({
                transaction,
                where: { is_active: true },
                attributes: [
                    'id',
                    'item_id',
                    'file_path',
                    'storage_driver'
                ],
                order: [['id', 'ASC']]
            }),

            withStockAvailabilitySql(
                includeAllocations => db.sequelize.query(`
                    SELECT
                        s.item_id,
                        s.variant_id,
                        SUM(GREATEST(
                            0,
                            ${availableStockSql('s', includeAllocations)}
                        )) AS available
                    FROM inventory_stock s
                    INNER JOIN inventory_locations l
                        ON l.id = s.location_id
                        AND l.is_active = 1
                        AND l.location_type = 'online'
                    WHERE s.is_active = 1
                    GROUP BY s.item_id, s.variant_id
                `, {
                    ...options,
                    type: QueryTypes.SELECT
                }),
                db.sequelize,
                transaction
            )
        ]);

        const byItem = new Map(
            items.map(item => [String(item.id), item])
        );

        const byBrand = new Map(
            brands.map(brand => [String(brand.id), brand.name])
        );

        const stock = new Map(
            stockRows.map(row => [
                `${row.item_id}:${row.variant_id}`,
                Number(row.available)
            ])
        );

        const media = new Map();
        const videosByItem = new Map();
        const groups = new Map();

        for (const video of videoRecords) {
            const key = String(video.get('item_id'));
            videosByItem.set(key, video.get('url') || '');
        }

        for (const image of images) {
            if (!await isValidUploadedImagePath(image.file_path)) {
                continue;
            }

            const key = String(image.item_id);
            const urls = media.get(key) || [];
            const url = buildImageUrl(image.file_path);

            if (!urls.includes(url)) {
                urls.push(url);
            }

            media.set(key, urls);
        }

        for (const variant of variants) {
            if (!Number(variant.is_active)) continue;

            const key = String(variant.item_id);

            groups.set(
                key,
                (groups.get(key) || 0) + 1
            );
        }

        const campaigns = await campaignService.getActiveCampaigns(
            now,
            transaction
        );

        const campaignsById = new Map(
            campaigns.map(campaign => [
                String(campaign.id),
                campaign
            ])
        );

        const prices = await resolveCatalogOffers(
            {
                ...db,
                Op,
                ...campaignService
            },
            {
                items,
                variants,
                now,
                campaigns,
                transaction
            }
        );

        return variants.map(variant => {
            const key = String(variant.item_id);
            const variantId = String(variant.id);
            const item = byItem.get(key);

            if (!item) {
                throw new Error('Incomplete catalog ownership');
            }

            const price = prices.get(variantId);

            const campaign = campaignsById.get(
                String(price?.campaign?.campaign_id)
            );

            return evaluateMetaProduct({
                item,
                variant,
                price,
                campaign,
                brand: byBrand.get(String(item.brand_id)),
                images: media.get(key) || [],
                videoUrl: videosByItem.get(key) || '',
                stock: stock.get(`${key}:${variantId}`) ?? 0,
                groupSize: groups.get(key) || 0
            });
        });
    });
}

function summarizeMetaCatalog(rows) {
    const reasons = {};

    for (const row of rows) {
        for (const reason of row.reasons) {
            reasons[reason] = (reasons[reason] || 0) + 1;
        }
    }

    const eligible = rows.filter(row => row.product).length;

    return {
        variants: rows.length,
        eligible,
        excluded: rows.length - eligible,
        reasons
    };
}

module.exports = {
    formatPrice,
    buildImageUrl,
    formatSalePeriod,
    evaluateMetaProduct,
    metaCatalog,
    summarizeMetaCatalog
};
