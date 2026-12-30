'use strict';

const { Op } = require('sequelize');
const { HttpError } = require('../utils/requestHelpers');
const { isValidPrice } = require('./priceAmount');
const { resolveCatalogOffers } = require('./customerPricingService');
const campaigns = require('./discountCampaignService');

const MAX_PRICE = 999999999999999n;
const active = value => value === true || value === 1 || value === '1';

function priceUnits(value) {
    if (!['number', 'string'].includes(typeof value) || !isValidPrice(value)) return null;
    const [whole, fraction = ''] = String(value).split('.');
    return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

function formatPrice(units) {
    if (units === null) return null;
    return `${units / 100n}.${String(units % 100n).padStart(2, '0')}`;
}

function getEligibleVariants(component) {
    if (!active(component.item?.is_active)) return [];
    return component.eligibleVariants.filter(entry => active(entry.is_enabled) && active(entry.variant?.is_active) &&
        String(entry.variant.item_id) === String(component.item_id) && priceUnits(entry.price_addition) !== null);
}

async function loadReferencePrices(models, items, variants, transaction, { regularOnly = false } = {}) {
    if (!variants.length) return { regular: new Map(), standalone: new Map() };
    const now = new Date();
    const rows = await models.ItemPrice.findAll({
        where: {
            item_id: items.map(item => item.id), variant_id: variants.map(variant => variant.id),
            currency: 'LKR', is_active: true, price_type: 'selling',
            [Op.and]: [
                { [Op.or]: [{ effective_from: null }, { effective_from: { [Op.lte]: now } }] },
                { [Op.or]: [{ effective_to: null }, { effective_to: { [Op.gte]: now } }] }
            ]
        },
        order: [['effective_from', 'DESC'], ['id', 'DESC']],
        transaction
    });
    const regular = new Map();
    for (const row of rows) {
        const key = String(row.variant_id);
        const variant = variants.find(candidate => String(candidate.id) === key);
        if (!regular.has(key) && variant && String(variant.item_id) === String(row.item_id)) {
            const amount = priceUnits(row.price);
            regular.set(key, amount > 0n ? amount : null);
        }
    }
    if (regularOnly) return { regular };
    const standalone = await resolveCatalogOffers({ ...models, Op, ...campaigns }, { items, variants, now, transaction });
    return { regular, standalone };
}

function priceRange(offer, choices) {
    const base = priceUnits(offer.base_price);
    if (!(base > 0n) || choices.length < 2 || choices.length > 5 || choices.some(entries => entries.length === 0)) return null;
    let min = base;
    let max = base;
    for (const entries of choices) {
        const amounts = entries.map(entry => priceUnits(entry.price_addition)).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
        min += amounts[0];
        max += amounts.at(-1);
    }
    if (max > MAX_PRICE) throw new HttpError(400, 'The maximum configured price exceeds the supported LKR amount.');
    return { minimum: formatPrice(min), maximum: formatPrice(max) };
}

async function previewCombo(models, offer, selections, transaction) {
    const groups = offer.components.map(getEligibleVariants);
    const range = priceRange(offer, groups);
    if (!range) throw new HttpError(409, 'Set a base price and eligible active variants for at least two components.');
    if (!Array.isArray(selections) || selections.length !== groups.length ||
        new Set(selections.map(selection => selection.component_id)).size !== groups.length) {
        throw new HttpError(400, 'Select one variant for every component.');
    }
    const picked = offer.components.map((component, index) => {
        const selection = selections.find(entry => entry.component_id === String(component.id));
        const match = groups[index].find(candidate => String(candidate.variant_id) === selection?.variant_id);
        if (!match) throw new HttpError(400, 'A selected variant is not eligible for its component.');
        return match;
    });
    const { regular, standalone } = await loadReferencePrices(
        models, offer.components.map(component => component.item), picked.map(entry => entry.variant), transaction
    );
    const configured = picked.reduce((sum, entry) => sum + priceUnits(entry.price_addition), priceUnits(offer.base_price));
    let comparison = 0n;
    let regularTotal = 0n;
    let hasAllReferences = true;
    let reliable = true;
    const components = picked.map(entry => {
        const key = String(entry.variant_id);
        const reference = regular.get(key) ?? null;
        if (reference > 0n) regularTotal += reference;
        else hasAllReferences = false;
        const cash = priceUnits(standalone.get(key)?.final_price);
        const comparable = reference > 0n && cash > 0n ? (cash < reference ? cash : reference) : null;
        if (comparable === null) reliable = false;
        else comparison += comparable;
        return {
            component_id: entry.combo_offer_item_id, variant_id: entry.variant_id,
            price_addition: formatPrice(priceUnits(entry.price_addition)),
            reference_price: formatPrice(reference), standalone_comparison_price: formatPrice(comparable)
        };
    });
    return {
        currency: 'LKR', revision: offer.revision, base_price: formatPrice(priceUnits(offer.base_price)),
        configured_price: formatPrice(configured), ...range, components,
        reference_total: hasAllReferences ? formatPrice(regularTotal) : null,
        comparison_basis: 'cash_standalone_before_shipping_without_coupons',
        standalone_comparison_price: reliable ? formatPrice(comparison) : null,
        savings: reliable && comparison > configured ? formatPrice(comparison - configured) : null,
        additional_discounts_allowed: false
    };
}

module.exports = { active, priceUnits, formatPrice, getEligibleVariants, loadReferencePrices, priceRange, previewCombo };
