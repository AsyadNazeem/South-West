'use strict';

const { Op } = require('sequelize');
const { Item, ItemVariant, ItemPrice, ItemPaymentPrice } = require('../models');
const { getProductsWithValidImages } = require('./productStockHistory');
const { resolveCatalogOffers } = require('../services/customerPricingService');
const campaignService = require('../services/discountCampaignService');

async function getEligibleCustomerVariantIds(variantIds, now = new Date(), transaction) {
    const ids = [...new Set((variantIds || []).filter(id => id != null).map(String))];
    if (!ids.length) return new Set();
    const variants = await ItemVariant.findAll({
        where: { id: { [Op.in]: ids }, is_active: true },
        attributes: ['id', 'item_id', 'is_active'], raw: true, transaction,
    });
    if (!variants.length) return new Set();
    return resolveEligibleVariantRows(variants, now, transaction);
}

async function resolveEligibleVariantRows(variants, now, transaction) {
    if (!variants.length) return new Set();

    const items = await Item.findAll({
        where: { id: { [Op.in]: [...new Set(variants.map(row => row.item_id))] }, is_active: true },
        attributes: ['id', 'category_id', 'brand_id', 'is_active'], raw: true, transaction,
    });
    const offers = await resolveCatalogOffers({ ItemPrice, ItemPaymentPrice, Op, ...campaignService },
        { items, variants, now, transaction });
    return new Set(offers.keys());
}

async function hasCustomerVisibleProduct(itemId, now = new Date(), transaction) {
    if (!(await getProductsWithValidImages([itemId], transaction)).has(String(itemId))) return false;
    const variants = await ItemVariant.findAll({
        where: { item_id: itemId, is_active: true },
        attributes: ['id', 'item_id', 'is_active'], raw: true, transaction,
    });

    const ownedVariants = variants.filter(
        row => String(row.item_id) === String(itemId)
    );

    return (await resolveEligibleVariantRows(ownedVariants, now, transaction)).size > 0;
}

module.exports = { getEligibleCustomerVariantIds, hasCustomerVisibleProduct };
