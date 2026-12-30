
'use strict';

const { isNewLabelActive } = require('../utils/itemNewLabel');
const { Op, QueryTypes } = require('sequelize');
const db = require('../models');
const { readStockAvailability, readOnlineAvailability, availableByVariant } = require('../services/stockAvailability');

const {
    createSeed,
    parseLimit,
    validateSeed,
    createStoreProductQueryFingerprint,
    createCursor,
    parseCursor,
} = require('../utils/storeProductPagination');

const {
    getEligibleProductPage,
    getEligibleBrandIds,
} = require('../utils/storeProductListingQuery');
const { getAllProductsWithValidImages, getProductsWithValidImages } = require('../utils/productStockHistory');
const { hasCustomerVisibleProduct } = require('../utils/customerProductEligibility');
const { isPaymentMethodEnabled, isPaymentQuoteEnabled } = require('../config/paymentAvailability');
const { createCustomerPricingService, resolveCatalogOffers } = require('../services/customerPricingService');
const {
    Item,
    ItemVariant,
    ItemPrice,
    ItemPaymentPrice,
    Brand,
    Category,
    Warranty,
    ItemImage,
    ItemVideo,
    ItemSpecificationValue,
    ItemSpecification,
    InventoryStock,
    InventoryLocation,
    ProductReview,
    ItemColor,
} = require('../models');

const {
    getActiveCampaigns,
    campaignTargetsItem,
    calculateDiscount,
    getBestVisualCampaignForItem
} = require('../services/discountCampaignService');

const {
    buildFileUrl,
    getResponsiveImageMetadata,
    isValidUploadedImagePath,
} = require('../utils/fileStorage');

async function getStoreProducts(req, res, { topRatedMode = false, landing = null } = {}) {
    try {
        const now = new Date();
        // Pagination is opt-in until frontend filters and sorting are integrated.
        const paginationEnabled = req.query.paginate === '1';
        const limit = paginationEnabled
            ? parseLimit(req.query.limit)
            : null;

        const catalogPage = req.query.catalogPage;
        const stableOrder = !topRatedMode && catalogPage === undefined && req.query.order === 'stable';
        if (req.query.order !== undefined && req.query.order !== 'stable') {
            return res.status(400).json({success:false,message:'Invalid product order.'});
        }
        const numberedKeys = ['paginate', 'limit', 'catalogPage', 'sort'];
        if (landing) numberedKeys.push('minPrice','maxPrice','minRating','brandIds','categoryIds','warrantyIds','colors','inStock');
        if (catalogPage !== undefined && (
            !paginationEnabled || topRatedMode || typeof catalogPage !== 'string' ||
            !/^[1-9]\d{0,3}$/.test(catalogPage) || Number(catalogPage) > 5000 ||
            (req.query.limit !== undefined && req.query.limit !== '20') || limit !== 20 ||
            (req.query.sort !== undefined && (landing ? !['relevance','price_asc','price_desc','name_asc'].includes(req.query.sort) : req.query.sort !== 'relevance')) ||
            Object.keys(req.query).some(key => !numberedKeys.includes(key))
        )) return res.status(400).json({success:false,message:'Invalid numbered catalog page.'});

        const scopeColumn = landing?.entity.kind === 'brand' ? 'brand_id' : 'category_id';
        const scopedItems = paginationEnabled && landing
            ? await Item.findAll({
                where: { is_active: true, [scopeColumn]: landing.ids },
                attributes: ['id'],
                raw: true,
            })
            : null;

        const imageItemIds = paginationEnabled
            ? [...(landing
                ? await getProductsWithValidImages(scopedItems.map(item => item.id))
                : await getAllProductsWithValidImages())]
            : [];

        const campaigns = await getActiveCampaigns(now);

        let pagination = null;
        let topRatedSummaries = new Map();
        let selectedPrices = new Map();
        let selectedIds = Array.isArray(req._storeProductIds)
            ? req._storeProductIds.map(String)
            : null;

        if (paginationEnabled) {
            const seed = req.query.seed || createSeed();

            if (!validateSeed(seed)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid pagination seed',
                });
            }

            const filters = {
                search: String(req.query.search || '').trim(),
                categoryIds: String(req.query.categoryIds || '')
                    .split(',')
                    .map(value => value.trim())
                    .filter(value => /^[1-9]\d*$/.test(value)),
                brandIds: String(req.query.brandIds || '')
                    .split(',')
                    .map(value => value.trim())
                    .filter(value => /^[1-9]\d*$/.test(value)),
                warrantyIds: String(req.query.warrantyIds || '')
                    .split(',')
                    .map(value => value.trim())
                    .filter(value => /^[1-9]\d*$/.test(value)),
                colors: String(req.query.colors || '')
                    .split(',')
                    .map(value => value.trim())
                    .filter(Boolean),
                minPrice: req.query.minPrice === undefined
                    ? null
                    : Number(req.query.minPrice),
                maxPrice: req.query.maxPrice === undefined
                    ? null
                    : Number(req.query.maxPrice),
                minRating: req.query.minRating === undefined
                    ? null
                    : Number(req.query.minRating),
                inStock: req.query.inStock === '1',
                offers: req.query.offers === '1',
            };

            if (landing) filters[scopeColumn === 'brand_id' ? 'brandIds' : 'categoryIds'] = landing.ids;
            if (stableOrder) {
                filters.orderMode = 'stable';
                if (filters.search) {
                    // Prefer the matching category and its active descendants.
                    // Example: Laptop matches Laptops, not Laptop Cooling Pads.
                    const term = filters.search.toLowerCase().replace(/\s+/g, ' ');
                    const terms = new Set([term, term.endsWith('s') ? term.slice(0,-1) : term+'s']);
                    const categories = await Category.findAll({
                        where:{is_active:true}, attributes:['id','name','parent_id'], raw:true
                    });
                    const ids = new Set(categories.filter(row => terms.has(String(row.name).trim().toLowerCase().replace(/\s+/g,' '))).map(row=>String(row.id)));
                    let changed = true;
                    while (changed) {
                        changed = false;
                        for (const row of categories) {
                            if (row.parent_id != null && ids.has(String(row.parent_id)) && !ids.has(String(row.id))) {
                                ids.add(String(row.id)); changed = true;
                            }
                        }
                    }
                    filters.searchCategoryIds = [...ids].sort();
                }
            }
            const sort = topRatedMode
                ? 'top_rated'
                : ['relevance', 'name_asc', 'price_asc', 'price_desc'].includes(req.query.sort)
                    ? req.query.sort
                    : 'relevance';

            const queryHash = createStoreProductQueryFingerprint({
                filters,
                sort,
                campaigns,
                imageItemIds,
            });

            const cursor = req.query.cursor
                ? parseCursor(
                    req.query.cursor,
                    seed,
                    queryHash
                )
                : null;

            if (req.query.cursor && !cursor) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid or expired pagination cursor',
                });
            }

            const pageRows = await getEligibleProductPage({
                sequelize: db.sequelize,
                seed,
                limit,
                cursor,
                catalogOffset: catalogPage === undefined ? null : (Number(catalogPage)-1)*20,
                now,
                filters,
                sort,
                campaigns,
                imageItemIds,
            });

            if (landing && catalogPage !== '1' && !pageRows.length) return res.status(404).json({success:false});
            const hasMore = pageRows.length > limit;
            const currentPage = hasMore
                ? pageRows.slice(0, limit)
                : pageRows;

            selectedIds = currentPage.map(row => String(row.id));
            selectedPrices = new Map(currentPage.filter(row => row.catalog_price != null).map(row => [String(row.id), Number(row.catalog_price)]));
            if (topRatedMode) {
                topRatedSummaries = new Map(currentPage.map(row => [String(row.id), {
                    rating: Number(row.rating),
                    count: Number(row.review_count),
                }]));
            }

            if (!topRatedMode) {
                const lastRow = currentPage[currentPage.length - 1];
                pagination = {
                    limit,
                    seed,
                    hasMore,
                    ...(landing ? {totalProducts:Number(pageRows[0]?.catalog_total || 0)} : {}),
                    ...(catalogPage === undefined || (!pageRows.length && catalogPage !== '1') ? {} : {
                        totalPages: Math.max(1, Math.ceil(Number(pageRows[0]?.catalog_total || 0) / limit)),
                    }),
                    nextCursor: catalogPage === undefined && hasMore && lastRow
                        ? createCursor(
                            lastRow.shuffle_score,
                            String(lastRow.id),
                            seed,
                            queryHash,
                            undefined,
                            lastRow.sort_value
                        )
                        : null,
                };
            }
        }

        // Only active products are publicly visible.
        let items = await Item.findAll({
            where: {
                is_active: true,
                ...(typeof req.query.publicId === 'string' && req.query.publicId.trim()
                    ? { public_id: req.query.publicId.trim() }
                    : {}),
                ...(selectedIds
                    ? { id: { [Op.in]: selectedIds } }
                    : {}),
            },
            attributes: [
                'id',
                'is_active',
                'public_id',
'slug',
                'item_code',
                'item_name',
                'description',
                'category_id',
                'brand_id',
                'item_type_id',
                'warranty_id',
                'condition',
                'shipping_weight',
                'shipping_weight_unit',
                'is_new',
                'new_label_expires_at_ms',
            ],
            include: [
                {
                    model: Brand,
                    as: 'brand',
                    attributes: ['id', 'name'],
                    required: false,
                    where: { is_active: true },
                },
                {
                    model: Category,
                    as: 'category',
                    attributes: ['id', 'name'],
                    required: false,
                    where: { is_active: true },
                },
                {
                    model: Warranty,
                    as: 'warranty',
                    attributes: [
                        'id',
                        'name',
                        'duration_value',
                        'duration_unit',
                    ],
                    required: false,
                    where: { is_active: true },
                },
                {
                    model: ItemImage,
                    as: 'images',
                    separate: true,
                    attributes: [
                        'id',
                        'file_name',
                        'file_path',
                        'alt_text',
                        'sort_order',
                        'is_primary',
                        'url',
                    ],
                    required: false,
                    where: { is_active: true },
                },
                {
                    model: ItemSpecificationValue,
                    as: 'specificationValues',
                    separate: true,
                    attributes: ['id', 'value'],
                    required: false,
                    include: [
                        {
                            model: ItemSpecification,
                            as: 'specification',
                            attributes: ['id', 'name', 'code'],
                            required: true,
                            where: { is_active: true },
                        },
                    ],
                },
            ],
            order: [['item_name', 'ASC']],
        });

        // Restore the exact database shuffle order after fetching associations.
        if (selectedIds) {
            const orderIndex = new Map(
                selectedIds.map((id, index) => [id, index])
            );

            items.sort(
                (a, b) =>
                    orderIndex.get(String(a.id)) -
                    orderIndex.get(String(b.id))
            );
        }

        const imageValidationCache = new Map();
        const validImagesByItem = new Map();

        async function validateListingImage(filePath) {
            if (!imageValidationCache.has(filePath)) {
                imageValidationCache.set(
                    filePath,
                    isValidUploadedImagePath(filePath)
                );
            }
            return imageValidationCache.get(filePath);
        }

        await Promise.all(items.map(async item => {
            const images = item.toJSON().images || [];
            const validImages = (await Promise.all(
                images.map(async image =>
                    await validateListingImage(image.file_path)
                        ? image
                        : null
                )
            )).filter(Boolean);

            validImagesByItem.set(String(item.id), validImages);
        }));

        if (paginationEnabled) {
            const validImageIds = await getProductsWithValidImages(
                items.map(item => item.id)
            );

            items = items.filter(item =>
                validImageIds.has(String(item.id)) &&
                validImagesByItem.get(String(item.id))?.length > 0
            );
        } else {
            items = items.filter(item =>
                validImagesByItem.get(String(item.id))?.length > 0
            );
        }
        const ids = items.map(item => item.id);

        // Catalog eligibility can change between page selection and association loading.
        if (catalogPage !== undefined && ids.length !== selectedIds.length) {
            return res.status(503).json({success:false, message:'The catalog changed. Please retry.'});
        }
        if (!ids.length) {
            return res.status(200).json({
                success: true,
                message: 'Store products retrieved successfully',
            ...(landing ? {entity:landing.entity, related:landing.related} : {}),
                data: [],
                ...(paginationEnabled && !topRatedMode ? {
                    pagination: {
                        ...pagination,
                        hasMore: false,
                        nextCursor: null,
                    },
                } : {}),
            });
        }

        const variants = await ItemVariant.findAll({
            where: {
                item_id: { [Op.in]: ids },
                is_active: true,
            },
            attributes: ['id', 'item_id', 'is_active'],
            order: [['id', 'ASC']],
        });

        const variantsByItem = new Map();
        const variantIds = variants.map(variant => variant.id);

        for (const variant of variants) {
            const key = String(variant.item_id);

            if (!variantsByItem.has(key)) {
                variantsByItem.set(key, []);
            }

            variantsByItem.get(key).push(variant);
        }

        const offersPromise = resolveCatalogOffers({ ItemPrice, ItemPaymentPrice, Op,
            getActiveCampaigns, campaignTargetsItem, calculateDiscount, methodEnabled: isPaymentMethodEnabled },
            { items, variants, now, campaigns });

        const stockWhere = {
            item_id: { [Op.in]: ids },
            is_active: true,
        };

        const stocksPromise = InventoryStock.findAll({
            where: {
                ...stockWhere,
                variant_id: { [Op.in]: variantIds },
            },
            attributes: [
                'id',
                'item_id',
                'variant_id',
                'quantity_on_hand',
                'quantity_reserved',
            ],
            include: [
                {
                    model: InventoryLocation,
                    as: 'location',
                    required: true,
                    attributes: [],
                    where: {
                        location_type: 'online',
                        is_active: true,
                    },
                },
            ],
        });

        const reviewsPromise = topRatedMode
            ? Promise.resolve([])
            : ProductReview.findAll({
                where: {
                    item_id: { [Op.in]: ids },
                    status: 'approved',
                },
                attributes: ['item_id', 'rating'],
            });

        // All three queries use the already-loaded item/variant ids and are
        // independent, so run them together instead of serializing DB latency.
        const [offers, stocks, reviews] = await Promise.all([
            offersPromise,
            stocksPromise,
            reviewsPromise,
        ]);

        const stockByVariant = availableByVariant(await readStockAvailability(db, stocks));

        const listingByItem = new Map();

        for (const item of items) {
            const itemKey = String(item.id);
            const itemVariants = variantsByItem.get(itemKey) || [];

            const valid = itemVariants.map(variant => offers.get(String(variant.id))).filter(Boolean);
            const lowest = valid.reduce((best, offer) => !best || offer.final_price < best.final_price ? offer : best, null);
            const availableQuantity = valid.reduce((sum, offer) => sum + (stockByVariant.get(String(offer.variant_id)) || 0), 0);
            listingByItem.set(itemKey, { currentPrice: lowest, availableQuantity });
        }

        // Only approved reviews contribute to customer ratings.
        const ratingByItem = topRatedMode
            ? topRatedSummaries
            : new Map();

        for (const review of reviews) {
            const key = String(review.item_id);
            const current = ratingByItem.get(key) || {
                total: 0,
                count: 0,
            };

            current.total += Number(review.rating);
            current.count += 1;
            ratingByItem.set(key, current);
        }

        const responsiveImageCache = new Map();
        const data = (await Promise.all(items.map(async item => {
                const product = item.toJSON();
                const key = String(item.id);
const listing = listingByItem.get(key);
const currentPrice = listing?.currentPrice || null;
const availableQuantity = listing?.availableQuantity || 0;
const rating = ratingByItem.get(key);

                const originalPrice = currentPrice?.original_price ?? null;
                const campaignDiscount = currentPrice?.campaign || null;

                const selectedVisual = getBestVisualCampaignForItem(
                    product,
                    campaigns
                );

                const campaignVisual = selectedVisual
                    ? {
                        id: selectedVisual.campaign_id,
                        campaign_name: selectedVisual.campaign_name,
                        frame_id: selectedVisual.frame_id,
                        frame_name: selectedVisual.frame_name,
                        frame_url: selectedVisual.frame_path
                            ? buildFileUrl(selectedVisual.frame_path)
                            : null,
                    }
                    : null;

                const specifications =
                    product.specificationValues || [];

                const colourSpec = specifications.find(value => {
                    const name =
                        value.specification?.name?.toLowerCase() || '';
                    const code =
                        value.specification?.code?.toLowerCase() || '';

                    return (
                        name === 'color' ||
                        name === 'colour' ||
                        code === 'color' ||
                        code === 'colour'
                    );
                });

                const validImages = validImagesByItem.get(key) || [];
                const images = await Promise.all(validImages.sort(
                    (a, b) =>
                        Number(b.is_primary) - Number(a.is_primary) ||
                        a.sort_order - b.sort_order
                ).map(async image => ({
                    ...image,
                    responsive_images: await getResponsiveImageMetadata(
                        image.file_path,
                        'products',
                        responsiveImageCache
                    ),
                })));

return {
    id: product.id,
    public_id: product.public_id,
    slug: product.slug,
    item_code: product.item_code,
    item_name: product.item_name,
                    description: product.description,
                    category_id: product.category_id,
                    category: product.category?.name || null,
                    brand_id: product.brand_id,
                    brand: product.brand?.name || null,
                    warranty_id: product.warranty_id,
                    warranty: product.warranty?.name || null,
                    condition: product.condition,
                    shipping_weight: product.shipping_weight,
                    shipping_weight_unit: product.shipping_weight_unit,
                    is_new: isNewLabelActive(product),
                    new_label_expires_at_ms: Number(product.new_label_expires_at_ms) || null,
            price: currentPrice?.final_price ?? null,

original_price: originalPrice,

discount_amount: campaignDiscount
    ? campaignDiscount.discount_amount
    : 0,

discount_percentage: campaignDiscount
    ? campaignDiscount.discount_percentage
    : 0,

discount_campaign: campaignDiscount
    ? {
        id: campaignDiscount.campaign_id,
        campaign_name: campaignDiscount.campaign_name
    }
    : null,

                    campaign_visual: campaignVisual,

currency: currentPrice?.currency || 'LKR',
in_stock: availableQuantity > 0,
available_quantity: availableQuantity,
                    rating: rating
                        ? Number((topRatedMode ? rating.rating : rating.total / rating.count).toFixed(2))
                        : null,
                    review_count: rating?.count || 0,
                    color: colourSpec?.value || null,
                    images,
                    image: images[0]?.url || null,
                };
            })))
            // Never advertise products without a valid selling price.
            .filter(product => Number(product.price) > 0 && product.images.length > 0);

        if (paginationEnabled && selectedPrices.size && (data.length !== selectedIds.length || data.some(row => selectedPrices.get(String(row.id)) !== row.price))) {
            return res.status(503).json({success:false, message:"The catalog changed. Please retry."});
        }
        if (catalogPage !== undefined && data.length !== selectedIds.length) {
            return res.status(503).json({success:false, message:'The catalog changed. Please retry.'});
        }
        if (typeof req.query.publicId === 'string' &&
            req.query.publicId.trim() &&
            data.length === 1) {
            const video = await ItemVideo.findOne({
                where: {
                    item_id: data[0].id,
                    is_active: true
                },
                attributes: ['id', 'file_path', 'storage_driver', 'mime_type']
            });

            if (video) {
                data[0].video = {
                    url: video.url,
                    mime_type: video.mime_type
                };
            }
        }

        if (req.query.publicId && data.length) {
            // Optional navigation must not make a valid product unavailable.
            const entities = await require('../services/storeLandings').inventory(db.sequelize).catch(error => {
                console.error('Product landing links unavailable', error.message);
                return [];
            });
            for (const product of data) {
                for (const kind of ['category','brand']) {
                    const entity = entities.find(e => e.kind === kind && e.id === String(product[kind+'_id']));
                    if (entity) product[kind+'_path'] = '/'+kind+'/'+entity.slug;
                }
            }
        }
        return res.status(200).json({
            success: true,
            message: 'Store products retrieved successfully',
            ...(landing ? {entity:landing.entity, related:landing.entity.kind === 'brand'
                ? landing.categories.filter(e => data.some(product => String(product.category_id) === e.id)) : landing.related} : {}),
            data: landing?.preview ? data.map(({public_id, slug, item_name, image, price, currency}) =>
                ({public_id, slug, item_name, image, price, currency})) : data,
            ...(paginationEnabled && !topRatedMode ? { pagination } : {}),
        });
    } catch (error) {
       console.error('Get store products failed:', error)
        return res.status(landing ? 503 : 500).json({
            success: false,
            message: 'Unable to retrieve store products',
        });
    }
}

function parseTopRatedLimit(value) {
    if (value === undefined || value === null || value === '') return 12;
    if (!/^\d+$/.test(String(value))) return 12;
    const requested = Number(value);
    if (!Number.isSafeInteger(requested) || requested < 1) return 12;
    return Math.min(requested, 25);
}

async function getTopRatedStoreProducts(req, res) {
    const limit = parseTopRatedLimit(req.query?.limit);
    return getStoreProducts({
        ...req,
        query: {
            paginate: '1',
            limit: String(limit),
            minRating: '4',
        },
    }, res, { topRatedMode: true });
}



async function getRelatedStoreProducts(req, res) {
    try {
        const { id } = req.params;

        if (!/^[1-9]\d*$/.test(String(id))) {
            return res.status(400).json({
                success: false,
                message: 'Invalid product ID',
            });
        }

        const currentItem = await Item.findOne({
            where: {
                id,
                is_active: true,
            },
            attributes: [
                'id',
                'category_id',
                'brand_id',
                'item_type_id',
            ],
        });

        if (!currentItem) {
            return res.status(404).json({
                success: false,
                message: 'Product not found',
            });
        }

        if (!(await hasCustomerVisibleProduct(currentItem.id))) {
            return res.status(404).json({
                success: false,
                message: 'Product not found',
            });
        }

        const conditions = [];

        if (currentItem.category_id) {
            conditions.push({
                category_id: currentItem.category_id,
            });
        }

        if (currentItem.item_type_id) {
            conditions.push({
                item_type_id: currentItem.item_type_id,
            });
        }

        if (!conditions.length) {
            return res.status(200).json({
                success: true,
                message: 'Related products retrieved successfully',
                data: [],
            });
        }

        const candidates = await Item.findAll({
            where: {
                is_active: true,
                id: { [Op.ne]: currentItem.id },
                [Op.or]: conditions,
            },
            attributes: [
                'id',
                'category_id',
                'brand_id',
                'item_type_id',
            ],
            limit: 60,
        });

        const getPriority = item => {
            const sameCategory =
                currentItem.category_id != null &&
                String(item.category_id) === String(currentItem.category_id);

            const sameBrand =
                currentItem.brand_id != null &&
                String(item.brand_id) === String(currentItem.brand_id);

            const sameType =
                currentItem.item_type_id != null &&
                String(item.item_type_id) === String(currentItem.item_type_id);

            if (sameCategory && sameBrand) return 3;
            if (sameCategory) return 2;
            if (sameType) return 1;

            return 0;
        };

        candidates.sort((a, b) =>
            getPriority(b) - getPriority(a) ||
            Number(a.id) - Number(b.id)
        );

        const candidateIds = candidates
            .filter(item => getPriority(item) > 0)
            .map(item => String(item.id));

        if (!candidateIds.length) {
            return res.status(200).json({
                success: true,
                message: 'Related products retrieved successfully',
                data: [],
            });
        }

        // Reuse the existing store product formatter for prices,
        // campaign discounts, images, ratings and stock information.
        let responseStatus = 200;
        let responseBody = null;

        const responseProxy = {
            status(code) {
                responseStatus = code;
                return this;
            },
            json(body) {
                responseBody = body;
                return this;
            },
        };

        await getStoreProducts(
            {
                ...req,
                _storeProductIds: candidateIds,
                query: {},
            },
            responseProxy
        );

        if (responseStatus !== 200 || !responseBody?.success) {
            return res.status(responseStatus).json(
                responseBody || {
                    success: false,
                    message: 'Unable to retrieve related products',
                }
            );
        }

        return res.status(200).json({
            success: true,
            message: 'Related products retrieved successfully',
            data: (responseBody.data || []).slice(0, 8),
        });
    } catch (error) {
        console.error('Get related store products failed:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to retrieve related products',
        });
    }
}

async function getStoreProductFilters(req, res) {
    try {
        const now = new Date();
        const [eligibleBrandIds, warranties, itemColors, specificationColors] =
            await Promise.all([
                getEligibleBrandIds({ sequelize: db.sequelize, now, imageItemIds: [...await getAllProductsWithValidImages()], campaigns: await getActiveCampaigns(now, undefined, { pricingOnly: true }) }),
                Warranty.findAll({
                    where: { is_active: true },
                    attributes: ['id', 'name'],
                    order: [['name', 'ASC']],
                }),
                ItemColor.findAll({
                    attributes: ['color_name', 'hex_code'],
                    order: [['color_name', 'ASC']],
                }),
                db.sequelize.query(`
                    SELECT DISTINCT TRIM(color_values.value) AS name
                    FROM item_specification_values AS color_values
                    INNER JOIN item_specifications AS color_specs
                        ON color_specs.id = color_values.specification_id
                    WHERE color_specs.is_active = 1
                      AND LOWER(color_specs.name) IN ('color', 'colour')
                      AND TRIM(color_values.value) <> ''
                    ORDER BY name ASC
                `, { type: QueryTypes.SELECT }),
            ]);
        const brands = await Brand.findAll({
            where: { is_active: true, id: { [Op.in]: eligibleBrandIds } },
            attributes: ['id', 'name'],
            order: [['name', 'ASC']],
        });

        const colorMap = new Map();

        for (const color of itemColors) {
            const name = String(color.color_name || '').trim();
            if (!name) continue;

            colorMap.set(name.toLowerCase(), {
                name,
                hex: color.hex_code || null,
            });
        }

        for (const color of specificationColors) {
            const name = String(color.name || '').trim();
            if (!name) continue;

            const key = name.toLowerCase();
            if (!colorMap.has(key)) {
                colorMap.set(key, { name, hex: null });
            }
        }

        const uniqueColors = [...colorMap.values()]
            .sort((a, b) => a.name.localeCompare(b.name));

        return res.status(200).json({
            success: true,
            data: {
                brands,
                warranties,
                colors: uniqueColors,
            },
        });
    } catch (error) {
        console.error('Get store product filters failed:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to retrieve product filters',
        });
    }
}

const {
    batteryDetails,
    isThirdPartyAppleCase
} = require('../services/merchantSpecialVariants');

async function getStoreProductVariants(req, res) {
    try {
        const { id } = req.params;

        if (!/^[1-9]\d*$/.test(String(id))) {
            return res.status(400).json({
                success: false,
                message: 'Invalid product ID',
            });
        }

        // Only expose variants belonging to active storefront products.
        const item = await Item.findOne({
            where: {
                id,
                is_active: true,
            },
            attributes: ['id', 'item_name', 'item_code', 'category_id', 'brand_id', 'item_type_id', 'is_active'],
        });

        if (!item) {
            return res.status(404).json({
                success: false,
                message: 'Product not found',
            });
        }

        if (!(await hasCustomerVisibleProduct(item.id))) {
            return res.status(404).json({
                success: false,
                message: 'Product not found',
            });
        }

        const variants = await require('../models').ItemVariant.findAll({
            where: {
                item_id: item.id,
                is_active: true,
            },
            attributes: [
                'id',
                'item_id',
                'variant_sku',
                'variant_name',
                'attributes',
                'is_default',
                'is_active',
            ],
            order: [
                ['is_default', 'DESC'],
                ['id', 'ASC'],
            ],
        });

        const now = new Date();
        const visibleVariants = variants;

        const manufacturer = item.brand_id
            ? await db.Brand.findByPk(item.brand_id, {
                attributes: ['name']
            })
            : null;

        const thirdPartyCase = isThirdPartyAppleCase(
            item,
            manufacturer?.name
        );

        const verifiedImages = new Map();

        if (
            process.env.MERCHANT_VARIANT_IMAGES_ENABLED === 'true'
            && variants.length
        ) {
            const assignments = await db.sequelize.query(`
                SELECT
                    a.variant_id,
                    a.image_id,
                    i.file_path
                FROM item_variant_image_assignments a
                INNER JOIN item_variants v
                    ON v.id = a.variant_id
                INNER JOIN item_images i
                    ON i.id = a.image_id
                    AND i.item_id = v.item_id
                WHERE v.item_id = :itemId
                    AND v.is_active = 1
                    AND i.is_active = 1
            `, {
                replacements: { itemId: item.id },
                type: QueryTypes.SELECT
            });

            for (const assignment of assignments) {
                if (await isValidUploadedImagePath(assignment.file_path)) {
                    verifiedImages.set(
                        String(assignment.variant_id),
                        String(assignment.image_id)
                    );
                }
            }
        }
        const stockByVariant = availableByVariant(
            await readOnlineAvailability(db, variants.map(variant => variant.id), { itemId: item.id })
        );

        const campaigns = await getActiveCampaigns(now);

        const customerPricing = createCustomerPricingService({
            ItemPrice, ItemPaymentPrice, Op, getActiveCampaigns,
            campaignTargetsItem, calculateDiscount, methodEnabled: isPaymentMethodEnabled
        });
        const data = (await Promise.all(
            visibleVariants.map(async variant => {
                const options = { item, variant, now, campaigns };
                const resolveOffer = async paymentMethod => {
                    try {
                        return await customerPricing.resolveVariantPrice({
                            ...options,
                            paymentMethod,
                            pricePreview: paymentMethod === 'card'
                        });
                    } catch (error) {
                        // Expected unavailable offers are omitted; database and
                        // unexpected application failures must not masquerade as stock changes.
                        if (error.statusCode === 409 && [
                            'INVALID_VARIANT', 'INVALID_SELLING_PRICE',
                            'INVALID_PAYMENT_PRICE', 'INVALID_FINAL_PRICE'
                        ].includes(error.code)) return null;
                        throw error;
                    }
                };
                const cash = await resolveOffer('cash');
                if (!cash) return null;
                const payment_prices = { cash: cash.final_price };
                if (isPaymentQuoteEnabled('card')) {
                    const offer = await resolveOffer('card');
                    if (offer) payment_prices.card = offer.final_price;
                }
                const originalPrice = cash.original_price;
                const campaignDiscount = cash.campaign;

                const availableQuantity = stockByVariant.get(String(variant.id)) ?? 0;

                // ItemVariant belongs to many ItemColor records.
                const variantWithColors =
                    await require('../models').ItemVariant.findByPk(
                        variant.id,
                        {
                            attributes: ['id'],
                            include: [
                                {
                                    model: ItemColor,
                                    as: 'colors',
                                    attributes: [
                                        'id',
                                        'color_name',
                                        'hex_code',
                                    ],
                                    through: {
                                        attributes: [],
                                    },
                                    required: false,
                                },
                            ],
                        }
                    );

                const colors = variantWithColors?.colors || [];

                return {
                    id: variant.id,
                    item_id: variant.item_id,
                    variant_sku: variant.variant_sku,
                    variant_name: variant.variant_name,
                    variant_description:
                        batteryDetails(item, variant)?.description || null,
                    manufacturer_brand_unknown: thirdPartyCase,
                    attributes: variant.attributes,
                    is_default: variant.is_default,
                    is_active: variant.is_active,
                    verified_image_id:
                        verifiedImages.get(String(variant.id)) || null,

                    // Prices are calculated on the backend.
                    selling_price: cash.final_price,
                    original_price: originalPrice,
                    discount_amount: campaignDiscount
                        ? campaignDiscount.discount_amount
                        : 0,
                    discount_percentage: campaignDiscount
                        ? campaignDiscount.discount_percentage
                        : 0,
                    discount_campaign: campaignDiscount
                        ? {
                            id: campaignDiscount.campaign_id,
                            campaign_name: campaignDiscount.campaign_name,
                        }
                        : null,
currency: cash.currency,
payment_prices,
available_quantity: availableQuantity,
in_stock: availableQuantity > 0,

// Multiple colours can belong to the same variant.
colors,
color: colors[0] || null,
                };
            })
        )).filter(Boolean);
        if (!data.length) {
            return res.status(404).json({ success: false, message: 'Product not found' });
        }

        // Only names of ordered, configured Select dimensions are public.
        // Variant values and commercial eligibility still come from the SKUs.
        let preferredAttributes = [];
        if (data.length > 1 && item.item_type_id) {
            const assignments = await db.ItemTypeSpecification.findAll({
                where: { item_type_id: item.item_type_id },
                attributes: ['id'],
                include: [{
                    model: ItemSpecification, as: 'specification', required: true,
                    attributes: ['name', 'options'],
                    where: { is_active: true, data_type: 'select' },
                }],
                order: [['sort_order', 'ASC'], ['id', 'ASC']],
            });
            preferredAttributes = assignments
                .filter(row => row.specification.options?.length)
                .map(row => row.specification.name);
        }
        return res.status(200).json({
            success: true,
            message: 'Store product variants retrieved successfully',
            data,
            preferred_attributes: preferredAttributes,
        });
    } catch (error) {
        console.error('Get store product variants failed:', {
            name: error.name,
            code: error.original?.code || error.parent?.code,
        });

        return res.status(500).json({
            success: false,
            message: 'Unable to retrieve product variants',
        });
    }
}


module.exports = {
    getStoreProducts,
    getTopRatedStoreProducts,
    getRelatedStoreProducts,
    getStoreProductFilters,
    getStoreProductVariants,
};
