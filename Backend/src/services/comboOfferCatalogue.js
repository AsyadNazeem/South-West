'use strict';

const { Op } = require('sequelize');
const { HttpError } = require('../utils/requestHelpers');
const { active, priceUnits, formatPrice, getEligibleVariants, loadReferencePrices, priceRange } = require('./comboOfferPricing');

const { createComboStockAllocationService } = require('./comboStockAllocation');
const independentInventory = require('./comboInventory');
const { previewConfiguration } = require('./comboOfferConfiguration');

const visible = { status: 'active', archived_at: null, currency: 'LKR' };
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const byPrice = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function groupBy(rows, field) {
    const groups = new Map();
    for (const row of rows) {
        const key = String(row[field]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }
    return groups;
}

function rangeAtOnlineLocations(offer, choices, stock) {
    const locations = new Map();
    for (const row of stock) {
        const key = String(row.location_id);
        if (!locations.has(key)) locations.set(key, new Set());
        locations.get(key).add(String(row.eligible_id));
    }
    const ranges = [...locations.values()].map(ids =>
        priceRange(offer, choices.map(group => group.filter(entry => ids.has(String(entry.id)))))
    ).filter(Boolean);
    if (!ranges.length) return null;
    const minimum = ranges.map(range => priceUnits(range.minimum)).sort(byPrice)[0];
    const maximum = ranges.map(range => priceUnits(range.maximum)).sort(byPrice).at(-1);
    return { minimum: formatPrice(minimum), maximum: formatPrice(maximum) };
}

function comparisonFor(choices, references, configured) {
    if (choices.some(group => group.length !== 1)) return {};
    let comparison = 0n;
    for (const [entry] of choices) {
        const key = String(entry.variant_id);
        const regular = references.regular.get(key);
        const standalone = priceUnits(references.standalone.get(key)?.final_price);
        if (!(regular > 0n && standalone > 0n)) return {};
        comparison += regular < standalone ? regular : standalone;
    }
    const savings = comparison - priceUnits(configured);
    if (savings <= 0n) return {};
    return {
        standalone_comparison_price: formatPrice(comparison),
        savings_amount: formatPrice(savings),
        savings_percentage: Number(savings * 100n / comparison)
    };
}

function createComboOfferCatalogue(models) {
    const { ComboOffer, ComboOfferItem, ComboOfferItemVariant, ComboOfferImage, Item, ItemVariant, sequelize } = models;

    const stockService = createComboStockAllocationService(models);

    async function hydrate(offers, transaction) {
        if (!offers.length) return [];
        const ids = offers.map(offer => offer.id);
        const independent = await independentInventory.balances(models, ids, transaction);
        const [components, images, stocks] = await Promise.all([
            ComboOfferItem.findAll({
                where: { combo_offer_id: ids },
                order: [['position', 'ASC']],
                include: [
                    { model: Item, as: 'item' },
                    { model: ComboOfferItemVariant, as: 'eligibleVariants', include: [{ model: ItemVariant, as: 'variant' }] }
                ],
                transaction
            }),
            ComboOfferImage.findAll({ where: { combo_offer_id: ids }, order: [['position', 'ASC']], transaction }),
            independent ? [] : stockService.readCatalogueStock(ids, transaction)
        ]);
        const groupedComponents = groupBy(components, 'combo_offer_id');
        const groupedImages = groupBy(images, 'combo_offer_id');
        const groupedStock = groupBy(stocks, 'combo_offer_id');
        const rows = [];
        for (const offer of offers) {
            const included = groupedComponents.get(String(offer.id)) || [];
            if (!offer.sku || !offer.name || !slugPattern.test(offer.slug) ||
                included.some(component => !component.position || component.units_per_combo !== 1) ||
                new Set(included.map(component => String(component.item_id))).size !== included.length) continue;
            const choices = included.map(getEligibleVariants);
            if (included.some((component, index) =>
                component.eligibleVariants.filter(entry => active(entry.is_enabled)).length !== choices[index].length)) continue;
            let configured, available;
            try {
                configured = priceRange(offer, choices);
                if (!configured) continue;
                available = independent ? ((independent.get(String(offer.id))?.available ?? 0) > 0 ? configured : null)
                    : rangeAtOnlineLocations(offer, choices, groupedStock.get(String(offer.id)) || []);
            } catch (error) {
                if (error instanceof HttpError && error.status === 400) continue;
                throw error;
            }
            rows.push({ offer, included, choices, configured, available, independentStock: independent ? (independent.get(String(offer.id))?.available ?? 0) : null, stock: groupedStock.get(String(offer.id)) || [], images: groupedImages.get(String(offer.id)) || [] });
        }
        return rows;
    }

    async function serialize(rows, transaction, detail = false) {
        const fixed = rows.filter(row => row.available && row.choices.every(group => group.length === 1));
        const items = [...new Map(fixed.flatMap(row => row.included.map(component => [String(component.item_id), component.item]))).values()];
        const variants = [...new Map(fixed.flatMap(row => row.choices.map(([entry]) => [String(entry.variant_id), entry.variant]))).values()];
        const references = await loadReferencePrices(models, items, variants, transaction);
        return rows.map(({ offer, included, choices, configured, available, images, independentStock }) => {
            const gallery = images.map(image => ({
                url: `/api/store/combo-offers/${offer.slug}/images/${image.id}`,
                alt_text: image.alt_text
            }));
            return {
                reference: offer.sku, slug: offer.slug, name: offer.name, description: offer.description,
                cover_image: images[0]?.position === 0 ? gallery[0] : null, gallery_images: gallery,
                product_count: included.length, currency: 'LKR', base_price: offer.base_price,
                minimum_configured_price: configured.minimum, maximum_configured_price: configured.maximum,
                available_from_price: available?.minimum ?? null,
                available_maximum_price: available?.maximum ?? null,
                ...(independentStock != null && { available_quantity: independentStock }),
                available: Boolean(available), requires_configuration: choices.some(group => group.length > 1),
                ...(available ? comparisonFor(choices, references, available.minimum) : {}),
                ...(detail ? { revision: offer.revision, components: included.map(component => ({ name: component.item.item_name })) } : {})
            };
        });
    }

    async function find(slug, transaction, id) {
        if (!id && (typeof slug !== 'string' || slug.length > 191 || !slugPattern.test(slug))) return null;
        const identity = id ? { id } : { slug };
        const offers = await ComboOffer.findAll({ where: { ...visible, ...identity }, limit: 1, transaction });
        return (await hydrate(offers, transaction))[0] ?? null;
    }

    return {
        list({ search = '', sort = 'newest', page = 1, featured = false } = {}) {
            return sequelize.transaction(async transaction => {
                const limit = featured ? 12 : 24;
                const offset = (page - 1) * limit;
                const need = offset + limit + 1;
                const candidates = [];
                const byOfferPrice = (a, b) => {
                    if (Boolean(a.available) !== Boolean(b.available)) return a.available ? -1 : 1;
                    const prices = byPrice(priceUnits((a.available || a.configured).minimum), priceUnits((b.available || b.configured).minimum));
                    return sort === 'price-desc' ? -prices : prices;
                };
                const where = { ...visible, ...(featured ? { show_on_homepage: true } : {}) };
                const searchTerm = search.trim().toLowerCase();
                let before;
                while (true) {
                    const offers = await ComboOffer.findAll({
                        where: { ...where, ...(before ? { id: { [Op.lt]: before } } : {}) },
                        order: [['id', 'DESC']], limit: 48, transaction
                    });
                    const hydrated = await hydrate(offers, transaction);
                    candidates.push(...hydrated.filter(row => {
                        if (!searchTerm) return true;

                        const fields = [
                            row.offer.name,
                            row.offer.description,
                            row.offer.sku,
                            ...row.included.map(
                                component => component.item?.item_name
                            )
                        ];

                        return fields.some(value =>
                            String(value ?? '')
                                .toLowerCase()
                                .includes(searchTerm)
                        );
                    }));
                    if (sort !== 'newest') candidates.sort(byOfferPrice);
                    candidates.length = Math.min(candidates.length, need);
                    if (offers.length < 48 || (sort === 'newest' && candidates.length >= need)) break;
                    before = offers.at(-1).id;
                }
                return {
                    data: await serialize(candidates.slice(offset, offset + limit), transaction),
                    has_more: page < 100 && candidates.length > offset + limit
                };
            });
        },
        detail(slug) {
            return sequelize.transaction(async transaction => {
                const row = await find(slug, transaction);
                return row ? (await serialize([row], transaction, true))[0] : null;
            });
        },
        configuration(slug, input) {
            return sequelize.transaction(async transaction => {
                const row = await find(slug, transaction);
                return row ? previewConfiguration(models, stockService, row, input, transaction) : null;
            });
        },
        cartCatalogueEntry: find,
        async cartConfiguration(row, input, transaction) {
            const preview = await previewConfiguration(models, stockService, row, input, transaction);
            const cover = row.images.find(image => image.position === 0);
            return {
                preview,
                name: row.offer.name,
                slug: row.offer.slug,
                cover_image: cover ? {
                    url: `/api/store/combo-offers/${row.offer.slug}/images/${cover.id}`, alt_text: cover.alt_text
                } : null
            };
        },
        image(slug, id) {
            return sequelize.transaction(async transaction => {
                const row = await find(slug, transaction);
                return row?.images.find(image => String(image.id) === id) ?? null;
            });
        }
    };
}

module.exports = { createComboOfferCatalogue };
