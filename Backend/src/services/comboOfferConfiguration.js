'use strict';

const { HttpError } = require('../utils/requestHelpers');
const { buildFileUrl, isValidUploadedImagePath, normalizeUploadPath } = require('../utils/fileStorage');
const { active, priceUnits, formatPrice, loadReferencePrices, previewCombo } = require('./comboOfferPricing');

const identifier = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;

function problem(status, code, message, data) {
    return Object.assign(new HttpError(status, message), { code, data });
}

function configurationInput(body) {
    const { revision, selections, quantity = 1, confirm = false } = body || {};
    if (!body || Object.keys(body).some(key => !['revision', 'selections', 'quantity', 'confirm'].includes(key)) ||
        !Number.isInteger(revision) || revision < 1 || revision > 4294967295 ||
        !Array.isArray(selections) || selections.length > 5 || typeof confirm !== 'boolean' ||
        !Number.isInteger(quantity) || quantity < 1 || quantity > 999 ||
        selections.some(selection => !selection || Object.keys(selection).length !== 2 ||
            !identifier(selection.component_id) || !identifier(selection.variant_id)) ||
        new Set(selections.map(selection => selection.component_id)).size !== selections.length) {
        throw problem(400, 'INVALID_CONFIGURATION', 'Send a current revision, a whole quantity from 1 to 999 and one variant per selected product.');
    }
    return { revision, selections, quantity, confirm };
}

function configurationAvailability(included, choices, stock, selected, quantity) {
    const locations = new Map();
    for (const row of stock) {
        if (Number(row.available_quantity) < quantity) continue;
        const id = String(row.location_id);
        if (!locations.has(id)) locations.set(id, new Set());
        locations.get(id).add(String(row.eligible_id));
    }
    const locationChoices = [...locations.values()].map(ids => choices.map(group =>
        group.filter(entry => ids.has(String(entry.id)))
    )).filter(groups => groups.every(group => group.length));
    // A location qualifies for a candidate when every other product can
    // honour its selection there. The candidate replaces its own selection.
    return choices.map((group, index) => new Set(group.filter(entry => locationChoices.some(groups =>
        groups.every((variants, slot) => {
            const requested = slot === index ? String(entry.variant_id) : selected.get(String(included[slot].id));
            return !requested || variants.some(option => String(option.variant_id) === requested);
        })
    )).map(entry => String(entry.variant_id))));
}

async function displayData(models, included, choices, transaction) {
    const itemIds = included.map(component => component.item_id);
    const variants = await models.ItemVariant.findAll({
        where: { id: choices.flat().map(entry => entry.variant_id) },
        attributes: ['id', 'item_id'],
        include: [{ model: models.ItemColor, as: 'colors', attributes: ['item_id', 'color_name', 'hex_code'], through: { attributes: [] } }],
        transaction
    });
    const [products, images] = await Promise.all([
        models.Item.findAll({
            where: { id: itemIds }, attributes: ['id', 'warranty_id', 'brand_id', 'condition'],
            include: [
                { model: models.Brand, as: 'brand', attributes: ['name'], required: false },
                { model: models.Warranty, as: 'warranty', attributes: ['name', 'duration_value', 'duration_unit'],
                    where: { is_active: true }, required: false },
                { model: models.ItemSpecificationValue, as: 'specificationValues', attributes: ['value'], include: [
                    { model: models.ItemSpecification, as: 'specification', attributes: ['name'], where: { is_active: true } }
                ] }
            ], transaction
        }),
        models.ItemImage.findAll({
            where: { item_id: itemIds, is_active: true },
            attributes: ['id', 'item_id', 'file_path', 'alt_text'],
            order: [['is_primary', 'DESC'], ['sort_order', 'ASC'], ['id', 'ASC']], transaction
        })
    ]);
    const validImages = (await Promise.all(images.map(async image => {
        const relative = normalizeUploadPath(image.file_path);
        return relative && await isValidUploadedImagePath(relative)
            ? { id: String(image.id), item: String(image.item_id), url: buildFileUrl(relative), alt_text: image.alt_text }
            : null;
    }))).filter(Boolean);
    return {
        products: new Map(products.map(product => [String(product.id), product])),
        colors: new Map(variants.map(variant => [String(variant.id), variant.colors
            .filter(color => String(color.item_id) === String(variant.item_id))
            .map(color => ({ color_name: color.color_name, hex_code: color.hex_code }))])),
        images: validImages
    };
}

const publicImage = image => image ? { url: image.url, alt_text: image.alt_text } : null;

async function previewConfiguration(models, stockService, row, input, transaction) {
    const { offer, included, choices, stock, independentStock } = row;
    if (input.revision !== offer.revision) {
        throw problem(409, 'STALE_COMBO_REVISION', 'This combo changed. Review the latest options and prices.', { revision: offer.revision });
    }
    const selected = new Map(input.selections.map(selection => [selection.component_id, selection.variant_id]));
    const byComponent = new Map(included.map((component, index) => [
        String(component.id), new Map(choices[index].map(entry => [String(entry.variant_id), entry]))
    ]));
    const picked = input.selections.map(({ component_id, variant_id }) => byComponent.get(component_id)?.get(variant_id));
    if (picked.some(entry => !entry)) {
        throw problem(422, 'INELIGIBLE_VARIANT', 'One or more selections are no longer eligible. Review the available options.',
            { revision: offer.revision, valid_component_ids: input.selections.filter((_, index) => picked[index]).map(entry => entry.component_id) });
    }

    const independent = independentStock != null;
    const feasible = independent
        ? choices.map(group => new Set(independentStock >= input.quantity ? group.map(entry => String(entry.variant_id)) : []))
        : configurationAvailability(included, choices, stock, selected, input.quantity);
    const complete = selected.size === included.length;
    const canComplete = feasible.every((ids, index) => {
        const pick = selected.get(String(included[index].id));
        return pick ? ids.has(pick) : ids.size > 0;
    });
    const available = !independent && complete && canComplete
        ? (await stockService.configuredAvailability(offer.id, input.selections.map(entry => entry.variant_id), { transaction })).available >= input.quantity
        : canComplete;
    if (input.confirm && !complete) {
        throw problem(422, 'INCOMPLETE_CONFIGURATION', 'Select one variant for every included product.');
    }
    if (input.confirm && !available) {
        throw problem(409, 'CONFIGURATION_OUT_OF_STOCK', 'These selections cannot be supplied together in the requested quantity.');
    }
    const pricing = complete ? await previewCombo(models, { ...offer.get(), components: included }, input.selections, transaction) : null;
    const additions = picked.reduce((sum, entry) => sum + priceUnits(entry.price_addition), 0n);
    const base = priceUnits(offer.base_price);
    const total = base + additions;
    const [{ products, colors, images }, references] = await Promise.all([
        displayData(models, included, choices, transaction),
        loadReferencePrices(models, included.map(component => component.item), choices.flat().map(entry => entry.variant), transaction)
    ]);
    const standalone = priceUnits(pricing?.standalone_comparison_price);
    return {
        revision: offer.revision, quantity: input.quantity, ...(independent && { available_quantity: independentStock }), currency: 'LKR', complete, available,
        confirmed: input.confirm, base_price: formatPrice(base), total_additions: formatPrice(additions),
        indicative_price: complete ? null : formatPrice(total),
        configured_price: pricing?.configured_price ?? null,
        configured_total: complete ? formatPrice(total * BigInt(input.quantity)) : null,
        standalone_comparison_price: available && pricing?.savings ? pricing.standalone_comparison_price : null,
        savings: available ? pricing?.savings ?? null : null,
        standalone_total: standalone > 0n ? formatPrice(standalone * BigInt(input.quantity)) : null,
        savings_total: standalone > total ? formatPrice((standalone - total) * BigInt(input.quantity)) : null,
        selections: input.selections.map((selection, index) => ({
            ...selection, price_addition: formatPrice(priceUnits(picked[index].price_addition))
        })),
        components: included.map((component, index) => {
            const id = String(component.id);
            const product = products.get(String(component.item_id));
            const media = images.filter(image => image.item === String(component.item_id));
            return {
                id, name: component.item.item_name, description: component.item.description,
                image: publicImage(media[0]), images: media.map(publicImage),
                brand: product?.brand?.name ?? null, condition: product?.condition ?? null,
                warranty: product?.warranty?.get({ plain: true }) ?? null,
                specifications: (product?.specificationValues || []).map(value => ({ name: value.specification.name, value: value.value })),
                variants: choices[index].map(entry => ({
                    id: String(entry.variant_id), variant_name: entry.variant.variant_name, variant_sku: entry.variant.variant_sku,
                    attributes: entry.variant.attributes,
                    regular_price: formatPrice(references.regular.get(String(entry.variant_id)) ?? null),
                    standalone_price: references.standalone.get(String(entry.variant_id))?.final_price ?? null,
                    colors: colors.get(String(entry.variant_id)) || [],
                    image: publicImage(media.find(image => image.id === String(entry.image_id))),
                    is_default: active(entry.variant.is_default), price_addition: formatPrice(priceUnits(entry.price_addition)),
                    in_stock: feasible[index].has(String(entry.variant_id))
                }))
            };
        })
    };
}

module.exports = { configurationInput, previewConfiguration };
