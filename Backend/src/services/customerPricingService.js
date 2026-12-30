'use strict';

const { isValidPrice } = require('./priceAmount');
const { findPaymentPrice } = require('./checkoutPaymentPrice');
const { isPaymentMethodEnabled } = require('../config/paymentAvailability');

function pricingError(code, message, statusCode = 409) {
    return Object.assign(new Error(message), { code, statusCode });
}

const active = value => value === true || value === 1 || value === '1';
const validId = value => (typeof value === 'string' ||
    (typeof value === 'number' && Number.isSafeInteger(value)) || typeof value === 'bigint') &&
    /^[1-9]\d{0,19}$/.test(String(value)) && BigInt(value) <= 18446744073709551615n;
const positive = value => ['number', 'string'].includes(typeof value) &&
    isValidPrice(value) && Number(value) > 0;

// Dependencies are injected for unit tests. Production callers can use the
// lazy default factory below. No writes or checkout side effects occur here.
function createCustomerPricingService({ ItemPrice, ItemPaymentPrice, Op,
    getActiveCampaigns, campaignTargetsItem, calculateDiscount,
    methodEnabled = isPaymentMethodEnabled }) {
    async function resolveVariantPrice({ item, variant, paymentMethod = 'cash',
        now = new Date(), transaction, campaigns, pricePreview = false }) {
        if (!item || !variant || !validId(item.id) || !validId(variant.id) ||
            !validId(variant.item_id) || String(item.id) !== String(variant.item_id) ||
            !active(item.is_active) || !active(variant.is_active)) {
            throw pricingError('INVALID_VARIANT', 'An active variant belonging to the active product is required.');
        }
        if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
            throw pricingError('INVALID_PRICE_TIME', 'Invalid pricing timestamp.', 400);
        }
        const method = paymentMethod === 'cod' ? 'cash' : paymentMethod;
        if (!['cash', 'card', 'koko', 'mintpay'].includes(method) || (!methodEnabled(method) && !(pricePreview === true && method === 'card'))) {
            throw pricingError('PAYMENT_DISABLED', 'Payment method is unavailable.', 400);
        }
        const selling = await ItemPrice.findOne({
            where: {
                item_id: item.id, variant_id: variant.id, price_type: 'selling',
                currency: 'LKR', is_active: true,
                [Op.and]: [
                    { [Op.or]: [{ effective_from: null }, { effective_from: { [Op.lte]: now } }] },
                    { [Op.or]: [{ effective_to: null }, { effective_to: { [Op.gte]: now } }] }
                ]
            },
            order: [['effective_from', 'DESC'], ['id', 'DESC']], transaction
        });
        if (!selling || !positive(selling.price)) {
            throw pricingError('INVALID_SELLING_PRICE', 'No valid current selling price for this variant.');
        }
        const payment = await findPaymentPrice(ItemPaymentPrice, item.id, variant.id, method, transaction);
        if ((!payment && method !== 'cash') || (payment && !positive(payment.price))) {
            throw pricingError('INVALID_PAYMENT_PRICE', 'No valid payment price for this variant and method.');
        }
        const base = Number(payment ? payment.price : selling.price);
        let best = null;
        // A supplied list must be the active campaign snapshot for the same now
        // and transaction. Fetch it once per request when pricing many variants.
        const currentCampaigns = campaigns === undefined ? await getActiveCampaigns(now, transaction) : campaigns;
        if (!Array.isArray(currentCampaigns)) throw pricingError('INVALID_CAMPAIGNS', 'Invalid campaign snapshot.');
        for (const campaign of currentCampaigns) {
            if (!campaignTargetsItem(campaign, item)) continue;
            if (!validId(campaign.id)) throw pricingError('INVALID_CAMPAIGN', 'Invalid campaign identity.');
            const discount = calculateDiscount(campaign, base);
            if (!discount || !isValidPrice(discount.discount_amount) ||
                !isValidPrice(discount.discounted_price) || discount.discount_amount > base ||
                Math.round((discount.discount_amount + discount.discounted_price) * 100) !== Math.round(base * 100)) {
                throw pricingError('INVALID_CAMPAIGN_PRICE', 'Campaign returned inconsistent monetary amounts.');
            }
            if (discount.discount_amount <= 0) continue;
            if (!best || discount.discount_amount > best.discount_amount ||
                (discount.discount_amount === best.discount_amount && BigInt(campaign.id) < BigInt(best.campaign_id))) {
                best = { ...discount, campaign_id: campaign.id, campaign_name: campaign.campaign_name,
                    allow_promo_code: campaign.allow_promo_code === true || campaign.allow_promo_code === 1 };
            }
        }
        const finalPrice = best ? best.discounted_price : base;
        if (!positive(finalPrice)) throw pricingError('INVALID_FINAL_PRICE', 'Campaign results in a non-purchasable price.');
        return {
            item_id: item.id, variant_id: variant.id, currency: 'LKR', payment_method: method,
            selling_price_id: selling.id, payment_price_id: payment ? payment.id : null,
            price_source: payment ? 'variant_payment' : 'variant_selling',
            original_price: base, discount_amount: best ? best.discount_amount : 0,
            final_price: finalPrice, campaign: best
        };
    }
    return { resolveVariantPrice };
}

// Load ordered price rows once, then reuse the authoritative resolver with
// request-local lookups. Never use this snapshot for final order creation.
async function resolveCatalogOffers(deps, { items, variants, now = new Date(), campaigns, transaction }) {
    const { ItemPrice, ItemPaymentPrice, Op } = deps;
    const result = new Map();
    if (!items.length || !variants.length) return result;
    const itemIds = items.map(item => item.id);
    const variantIds = variants.map(variant => variant.id);
    const scope = { item_id: { [Op.in]: itemIds }, variant_id: { [Op.in]: variantIds },
        currency: 'LKR', is_active: true };
    const [sellingRows, paymentRows, activeCampaigns] = await Promise.all([
        ItemPrice.findAll({
            attributes: ['id', 'item_id', 'variant_id', 'price'],
            raw: true,
            where: { ...scope, price_type: 'selling', [Op.and]: [
            { [Op.or]: [{ effective_from: null }, { effective_from: { [Op.lte]: now } }] },
            { [Op.or]: [{ effective_to: null }, { effective_to: { [Op.gte]: now } }] }
        ] }, order: [['effective_from', 'DESC'], ['id', 'DESC']], transaction }),
        ItemPaymentPrice.findAll({
            attributes: ['id', 'item_id', 'variant_id', 'price'],
            raw: true,
            where: { ...scope, payment_method: 'cash' },
            order: [['id', 'DESC']], transaction }),
        campaigns === undefined ? deps.getActiveCampaigns(now, transaction) : campaigns
    ]);
    const key = row => `${row.item_id}:${row.variant_id}`;
    const firstRows = rows => {
        const map = new Map();
        for (const row of rows) if (!map.has(key(row))) map.set(key(row), row);
        return map;
    };
    const selling = firstRows(sellingRows), payments = firstRows(paymentRows);
    const service = createCustomerPricingService({ ...deps,
        ItemPrice: { findOne: async ({where}) => selling.get(key(where)) || null },
        ItemPaymentPrice: { findOne: async ({where}) => payments.get(key(where)) || null }
    });
    const itemById = new Map(items.map(item => [String(item.id), item]));
    for (const variant of variants) {
        try {
            const offer = await service.resolveVariantPrice({ item: itemById.get(String(variant.item_id)),
                variant, now, campaigns: activeCampaigns, transaction });
            result.set(String(variant.id), offer);
        } catch (error) {
            if (error.statusCode !== 409 || !['INVALID_VARIANT', 'INVALID_SELLING_PRICE',
                'INVALID_PAYMENT_PRICE', 'INVALID_FINAL_PRICE'].includes(error.code)) throw error;
        }
    }
    return result;
}

function resolveVariantPrice(options) {
    const { Op } = require('sequelize');
    const { ItemPrice, ItemPaymentPrice } = require('../models');
    const campaigns = require('./discountCampaignService');
    return createCustomerPricingService({ ItemPrice, ItemPaymentPrice, Op, ...campaigns }).resolveVariantPrice(options);
}

module.exports = { createCustomerPricingService, resolveVariantPrice, resolveCatalogOffers };
