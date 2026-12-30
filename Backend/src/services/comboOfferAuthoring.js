'use strict';

const { randomBytes } = require('crypto');
const { Op, Transaction } = require('sequelize');
const models = require('../models');
const { HttpError } = require('../utils/requestHelpers');
const { recordAuditLog } = require('./auditLogService');
const { active, priceUnits, formatPrice, loadReferencePrices, priceRange, getEligibleVariants } = require('./comboOfferPricing');
const { parseWeight } = require('./shippingWeight');
const { readOnlineAvailability, readStockAvailability, stockDecimal } = require('./stockAvailability');
const { isValidUploadedImagePath } = require('../utils/fileStorage');
const { serializeComboImage, readComboImage } = require('./comboOfferImages');

const { sequelize, ComboOffer, ComboOfferItem, ComboOfferItemVariant, ComboOfferImage,
    ComboStockAllocation, InventoryStock, InventoryLocation, Item, ItemVariant, ItemImage,
    ItemColor, ItemSpecificationValue, ItemSpecification, Warranty } = models;

function identifier(value, label = 'ID') {
    if (!['string', 'number', 'bigint'].includes(typeof value) ||
        (typeof value === 'number' && !Number.isSafeInteger(value)) ||
        !/^[1-9][0-9]{0,19}$/.test(String(value)) || BigInt(value) > 18446744073709551615n) {
        throw new HttpError(400, `A valid ${label} is required.`);
    }
    return String(value);
}

function fields(body, allowed) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'An object is required.');
    const unexpected = Object.keys(body).find(field => !allowed.includes(field));
    if (unexpected) throw new HttpError(400, `Unsupported field: ${unexpected}.`);
}

function text(value, label, max, optional = false) {
    if (optional && (value === null || value === '')) return null;
    if (typeof value !== 'string' || value.trim().length > max || (!optional && !value.trim())) {
        throw new HttpError(400, `${label} must be text of up to ${max} characters.`);
    }
    return value.trim() || null;
}

const { parsePackagingWeight } = require('./comboCheckoutWeight');

const metadataFields = ['sku', 'slug', 'name', 'description', 'base_price', 'currency', 'packaging_weight', 'packaging_weight_unit'];
function metadata(body, create = false) {
    const result = {};
    if (create || Object.hasOwn(body, 'sku')) {
        result.sku = text(body.sku, 'SKU', 100).toUpperCase();
        if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(result.sku)) throw new HttpError(400, 'Invalid combo SKU.');
    }
    if (create || Object.hasOwn(body, 'slug')) {
        result.slug = text(body.slug, 'Slug', 191).toLowerCase();
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(result.slug)) throw new HttpError(400, 'Invalid combo slug.');
    }
    if (create || Object.hasOwn(body, 'name')) result.name = text(body.name, 'Name', 255);
    if (Object.hasOwn(body, 'description')) result.description = text(body.description, 'Description', 16000, true);
    if (Object.hasOwn(body, 'packaging_weight') || Object.hasOwn(body, 'packaging_weight_unit')) {
        const value = parsePackagingWeight(body.packaging_weight, body.packaging_weight_unit);
        if (!value) throw new HttpError(400, 'Enter a nonnegative packaging weight in kg or g with up to three decimal places.');
        result.packaging_weight = value.value;
        result.packaging_weight_unit = value.unit;
    }
    if (Object.hasOwn(body, 'base_price')) {
        const amount = priceUnits(body.base_price);
        if (body.base_price !== null && !(amount > 0n)) throw new HttpError(400, 'Base price must be a positive LKR amount or null.');
        result.base_price = formatPrice(amount);
    }
    if (Object.hasOwn(body, 'currency') && body.currency !== 'LKR') throw new HttpError(400, 'Currency must be LKR.');
    return result;
}

function pagination(query) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000 ||
        !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
        throw new HttpError(400, 'Invalid pagination.');
    }
    return { page, pageSize, limit: pageSize, offset: (page - 1) * pageSize };
}

function paginated(rows, count, { page, pageSize }) {
    return { data: rows, pagination: { page, pageSize, total: count, totalPages: Math.ceil(count / pageSize) } };
}

function search(query, columns) {
    if (query.search === undefined || query.search === '') return {};
    const needle = text(query.search, 'Search', 100);
    return { [Op.or]: columns.map(column => ({ [column]: { [Op.like]: `%${needle.replace(/[\\%_]/g, '\\$&')}%` } })) };
}

const itemAttributes = ['id', 'item_code', 'item_name', 'description', 'is_active',
    'shipping_weight', 'shipping_weight_unit', 'shipping_weight_verified'];
const itemInclude = () => [
    { model: ItemImage, as: 'images', separate: true, where: { is_active: true },
        order: [['is_primary', 'DESC'], ['sort_order', 'ASC'], ['id', 'ASC']] },
    { model: ItemSpecificationValue, as: 'specificationValues', separate: true,
        include: [{ model: ItemSpecification, as: 'specification' }] },
    { model: Warranty, as: 'warranty' }
];

async function getOffer(value, transaction, lock = false) {
    const offer = await ComboOffer.findByPk(identifier(value, 'combo ID'), {
        transaction, ...(lock && { lock: transaction.LOCK.UPDATE })
    });
    if (!offer) throw new HttpError(404, 'Combo Offer not found.');
    return offer;
}

async function detail(offer, transaction) {
    const [components, images] = await Promise.all([
        ComboOfferItem.findAll({
            where: { combo_offer_id: offer.id }, order: [['position', 'ASC']], transaction,
            include: [
                { model: Item, as: 'item', attributes: itemAttributes, include: itemInclude() },
                { model: ComboOfferItemVariant, as: 'eligibleVariants', separate: true,
                    order: [['id', 'ASC']], include: [{ model: ItemVariant, as: 'variant' }] }
            ]
        }),
        ComboOfferImage.findAll({ where: { combo_offer_id: offer.id }, order: [['position', 'ASC']], transaction })
    ]);
    return { ...offer.toJSON(), components, images };
}

async function getComponent(offer, value, transaction) {
    const component = await ComboOfferItem.findOne({
        where: { id: identifier(value, 'component ID'), combo_offer_id: offer.id }, transaction
    });
    if (!component) throw new HttpError(404, 'Component not found in this Combo Offer.');
    return component;
}

function audit(req, offer, action, transaction, values) {
    return recordAuditLog({
        userId: req.user.id, action, module: 'combo_offers', entityType: 'combo_offer',
        entityId: offer.id, newValues: values, ipAddress: req.ip, userAgent: req.get('user-agent'),
        requestId: req.id, transaction
    });
}

async function mutate(req, action, work, { statusChange = false } = {}) {
    const revision = Number(identifier(req.body?.revision, 'revision'));
    if (!Number.isSafeInteger(revision) || revision > 4294967295) throw new HttpError(400, 'Invalid revision.');
    return sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async transaction => {
        const offer = await getOffer(req.params.id, transaction, true);
        if (offer.revision !== revision) throw Object.assign(new HttpError(409, 'Combo Offer changed. Reload before editing.'), {
            code: 'STALE_COMBO_REVISION', revision: offer.revision
        });
        if (offer.status === 'archived') {
            throw new HttpError(409, 'Archived Combo Offers cannot be edited.');
        }
        const result = await work(offer, transaction) || {};

        if (!statusChange && offer.status === 'active') {
            const validation = await readiness(
                await detail(offer, transaction),
                transaction
            );

            if (!validation.ready) {
                throw new HttpError(
                    409,
                    'This change would make the active Combo Offer invalid. Deactivate it before making this change.'
                );
            }
        }
        await offer.update({ updated_by: req.user.id, revision: revision + 1 }, { transaction });
        await offer.reload({ transaction });
        await audit(req, offer, action, transaction, { revision: offer.revision, ...result.audit });
        return { id: offer.id, revision: offer.revision, status: offer.status, ...result.data };
    });
}

async function create(req) {
    fields(req.body, metadataFields);
    return sequelize.transaction(async transaction => {
        const offer = await ComboOffer.create({
            ...metadata(req.body, true), created_by: req.user.id, updated_by: req.user.id
        }, { transaction });
        await require('./comboInventory').initialize(models, offer.id, req.user.id, transaction);
        await audit(req, offer, 'COMBO_OFFER_CREATED', transaction, { sku: offer.sku, revision: offer.revision });
        return offer;
    });
}

async function list(query) {
    const page = pagination(query);
    const where = search(query, ['sku', 'slug', 'name']);
    if (query.status) {
        if (!['draft', 'active', 'inactive', 'archived'].includes(query.status)) throw new HttpError(400, 'Invalid combo status.');
        where.status = query.status;
    }
    const { rows, count } = await ComboOffer.findAndCountAll({ where,
        limit: page.limit, offset: page.offset, order: [['updated_at', 'DESC'], ['id', 'DESC']] });
    return paginated(rows, count, page);
}

async function products(query) {
    const page = pagination(query);
    const where = { is_active: true, ...search(query, ['item_code', 'item_name']) };
    if (where[Op.or]) {
        const pattern = where[Op.or][0].item_code[Op.like];
        where[Op.or].push(sequelize.literal(`EXISTS (SELECT 1 FROM item_variants sku
            WHERE sku.item_id = \`Item\`.id AND sku.variant_sku LIKE ${sequelize.escape(pattern)})`));
    }
    const { rows, count } = await Item.findAndCountAll({
        where, attributes: itemAttributes, include: itemInclude(),
        limit: page.limit, offset: page.offset, order: [['item_name', 'ASC'], ['id', 'ASC']]
    });
    const variants = rows.length ? await ItemVariant.findAll({
        where: { item_id: rows.map(item => item.id), is_active: true },
        attributes: ['id', 'item_id', 'is_active']
    }) : [];
    const { regular } = await loadReferencePrices(models, rows, variants, undefined, { regularOnly: true });
    const lowest = new Map();
    for (const variant of variants) {
        const price = regular.get(String(variant.id));
        const key = String(variant.item_id);
        if (price > 0n && (!lowest.has(key) || price < lowest.get(key))) lowest.set(key, price);
    }
    return paginated(rows.map(row => ({
        ...row.toJSON(), regular_price_from: formatPrice(lowest.get(String(row.id)) ?? null)
    })), count, page);
}

async function variants(itemId, query) {
    const item = await Item.findByPk(identifier(itemId, 'product ID'), { attributes: itemAttributes, include: itemInclude() });
    if (!item) throw new HttpError(404, 'Product not found.');
    const page = pagination(query);
    const { rows, count } = await ItemVariant.findAndCountAll({
        where: { item_id: item.id, ...search(query, ['variant_name', 'variant_sku']) },
        include: [{ model: ItemColor, as: 'colors', through: { attributes: [] } }], distinct: true,
        limit: page.limit, offset: page.offset, order: [['is_default', 'DESC'], ['id', 'ASC']]
    });
    const ids = rows.map(row => row.id);
    const independent = await require('./comboInventory').enabled(sequelize);
    const [{ regular, standalone }, inventory] = await Promise.all([
        loadReferencePrices(models, [item], rows),
        independent ? [] : readOnlineAvailability(models, ids)
    ]);
    const configurableImages = (await Promise.all(item.images.map(async image =>
        active(image.is_active) && await isValidUploadedImagePath(image.file_path)
            ? { id: String(image.id), url: image.url, alt_text: image.alt_text, name: image.file_name } : null
    ))).filter(Boolean);
    return {
        product: item,
        configurable_images: configurableImages,
        ...paginated(rows.map(variant => ({
            ...variant.toJSON(), images: item.images, image_source: 'product',
            reference_price: formatPrice(regular.get(String(variant.id)) ?? null),
            standalone_cash_price: standalone.get(String(variant.id))?.final_price ?? null,
            ...(!independent && { sellable_quantity: stockDecimal(inventory.reduce((sum, row) =>
                String(row.stock.variant_id) === String(variant.id) ? sum + row.available : sum, 0n)) }),
            publication_eligible: active(item.is_active) && active(variant.is_active) && regular.get(String(variant.id)) > 0n
        })), count, page)
    };
}

async function addComponent(offer, itemId, actor, transaction) {
    const item = await Item.findByPk(identifier(itemId, 'product ID'), { transaction });
    if (!item) throw new HttpError(404, 'Product not found.');
    const rows = await ComboOfferItem.findAll({ where: { combo_offer_id: offer.id }, transaction });
    if (rows.length >= 5) throw new HttpError(400, 'A Combo Offer supports up to five products.');
    if (rows.some(row => String(row.item_id) === String(item.id))) throw new HttpError(409, 'This product is already a component.');
    const position = [1, 2, 3, 4, 5].find(slot => !rows.some(row => row.position === slot));
    const component = await ComboOfferItem.create({
        combo_offer_id: offer.id, item_id: item.id, position, created_by: actor, updated_by: actor
    }, { transaction });
    const activeVariants = await ItemVariant.findAll({
        where: { item_id: item.id, is_active: true }, limit: 2, transaction
    });
    if (active(item.is_active) && activeVariants.length === 1 && active(activeVariants[0].is_default)) {
        await ComboOfferItemVariant.create({
            combo_offer_id: offer.id, combo_offer_item_id: component.id, item_id: item.id,
            variant_id: activeVariants[0].id, created_by: actor, updated_by: actor
        }, { transaction });
    }
    return component;
}

function ordering(values, rows, label) {
    if (!Array.isArray(values) || values.length !== rows.length) throw new HttpError(400, `Supply every ${label} ID once.`);
    const ids = values.map(value => identifier(value, label + ' ID'));
    if (new Set(ids).size !== ids.length || ids.some(id => !rows.some(row => String(row.id) === id))) {
        throw new HttpError(400, `Supply every ${label} ID once.`);
    }
    return ids;
}

async function reorderComponents(offer, values, actor, transaction) {
    const rows = await ComboOfferItem.findAll({ where: { combo_offer_id: offer.id }, transaction });
    const ids = ordering(values, rows, 'component');
    if (!ids.length) return ids;
    await ComboOfferItem.update({ position: null }, { where: { combo_offer_id: offer.id }, transaction });
    for (let position = 0; position < ids.length; position++) {
        await ComboOfferItem.update({ position: position + 1, updated_by: actor }, { where: { id: ids[position] }, transaction });
    }
    return ids;
}

async function setVariants(offer, component, input, actor, transaction) {
    if (!Array.isArray(input) || input.length > 100) throw new HttpError(400, 'Provide at most 100 variant configurations.');
    const updates = new Map();
    for (const row of input) {
        fields(row, ['variant_id', 'is_enabled', 'price_addition', 'image_id']);
        const id = identifier(row.variant_id, 'variant ID');
        const surcharge = priceUnits(Object.hasOwn(row, 'price_addition') ? row.price_addition : '0.00');
        if (updates.has(id) || surcharge === null || (row.is_enabled !== undefined && typeof row.is_enabled !== 'boolean')) {
            throw new HttpError(400, 'Variants must be distinct and additions must be non-negative LKR amounts.');
        }
        const image_id = row.image_id === null ? null : row.image_id === undefined ? undefined : identifier(row.image_id, 'image ID');
        updates.set(id, { price_addition: formatPrice(surcharge), is_enabled: row.is_enabled ?? true,
            ...(image_id === undefined ? {} : { image_id }) });
    }
    const imageIds = [...new Set([...updates.values()].map(row => row.image_id).filter(Boolean))];
    if (imageIds.length) {
        const images = await ItemImage.findAll({ where: { id: imageIds, item_id: component.item_id, is_active: true }, transaction });
        if (images.length !== imageIds.length ||
            (await Promise.all(images.map(image => isValidUploadedImagePath(image.file_path)))).some(valid => !valid)) {
            throw new HttpError(400, 'Choose an active uploaded image belonging to this component product.');
        }
    }
    const variants = await ItemVariant.findAll({ where: { id: [...updates.keys()], item_id: component.item_id }, transaction });
    if (variants.length !== updates.size) throw new HttpError(400, 'Every variant must belong to this component product.');
    for (const variant of variants) {
        if (updates.get(String(variant.id)).is_enabled && !active(variant.is_active)) {
            throw new HttpError(400, 'Inactive variants cannot be enabled.');
        }
    }
    const existing = await ComboOfferItemVariant.findAll({ where: { combo_offer_item_id: component.id }, transaction });
    for (const variant of existing) {
        const id = String(variant.variant_id);
        const values = updates.get(id) ?? { is_enabled: false };
        await variant.update({ ...values, updated_by: actor }, { transaction });
        updates.delete(id);
    }
    for (const [variantId, values] of updates) {
        await ComboOfferItemVariant.create({
            ...values, variant_id: variantId, combo_offer_id: offer.id, combo_offer_item_id: component.id,
            item_id: component.item_id, created_by: actor, updated_by: actor
        }, { transaction });
    }
}

async function duplicate(req) {
    fields(req.body ?? {}, ['revision']);
    return sequelize.transaction(async transaction => {
        const source = await getOffer(req.params.id, transaction, true);
        if (req.body?.revision !== undefined && String(source.revision) !== identifier(req.body.revision, 'revision')) {
            throw new HttpError(409, 'Source Combo Offer changed. Reload before duplicating.');
        }
        const snapshot = await detail(source, transaction);
        const suffix = randomBytes(8).toString('hex');
        const created = await ComboOffer.create({
            sku: `${source.sku.slice(0, 83)}-${suffix.toUpperCase()}`,
            slug: `${source.slug.slice(0, 174).replace(/-+$/, '')}-${suffix}`,
            name: `${source.name.slice(0, 248)} (copy)`, description: source.description, base_price: source.base_price,
            packaging_weight: source.packaging_weight, packaging_weight_unit: source.packaging_weight_unit,
            created_by: req.user.id, updated_by: req.user.id
        }, { transaction });
        for (const component of snapshot.components) {
            const copy = await ComboOfferItem.create({
                combo_offer_id: created.id, item_id: component.item_id, position: component.position,
                created_by: req.user.id, updated_by: req.user.id
            }, { transaction });
            for (const variant of component.eligibleVariants) {
                await ComboOfferItemVariant.create({
                    combo_offer_id: created.id, combo_offer_item_id: copy.id, item_id: copy.item_id,
                    variant_id: variant.variant_id, price_addition: variant.price_addition, is_enabled: variant.is_enabled,
                    created_by: req.user.id, updated_by: req.user.id
                }, { transaction });
            }
        }
        await require('./comboInventory').initialize(models, created.id, req.user.id, transaction);
        await created.reload({ transaction });
        await audit(req, created, 'COMBO_OFFER_DUPLICATED', transaction, { source_combo_offer_id: source.id });
        return created;
    });
}

async function comboPublicationEnabled(transaction) {
    return require('./comboCheckoutGate')
        .applicationComboEnabled(sequelize, transaction);
}

async function readiness(offer, transaction) {
    const issues = [];
    if (offer.status === 'archived') issues.push({ code: 'OFFER_ARCHIVED' });
    if (offer.components.length < 2 || offer.components.length > 5) issues.push({ code: 'COMPONENT_COUNT' });
    if (offer.components.some(component => !Number.isInteger(component.position))) issues.push({ code: 'COMPONENT_ORDER_REQUIRED' });
    if (!(priceUnits(offer.base_price) > 0n)) issues.push({ code: 'BASE_PRICE_REQUIRED' });
    const cover = offer.images.find(image => image.position === 0);
    if (!cover || !await readComboImage(cover.storage_key)) issues.push({ code: 'VALID_COVER_REQUIRED' });
    const choices = offer.components.map(getEligibleVariants);
    const references = await loadReferencePrices(models, offer.components.map(component => component.item).filter(Boolean),
        choices.flat().map(entry => entry.variant), transaction);
    for (const [index, component] of offer.components.entries()) {
        const issue = code => issues.push({ component_id: component.id, code });
        if (!active(component.item?.is_active)) issue('PRODUCT_INACTIVE_OR_MISSING');
        if (!choices[index].length) issue('ELIGIBLE_VARIANT_REQUIRED');
        if (component.eligibleVariants.some(entry => active(entry.is_enabled) &&
            !choices[index].some(choice => String(choice.id) === String(entry.id)))) issue('INELIGIBLE_ENABLED_VARIANT');
        if (choices[index].some(entry => !(references.regular.get(String(entry.variant_id)) > 0n))) issue('VARIANT_REFERENCE_PRICE_REQUIRED');
        if (!parseWeight(component.item?.shipping_weight, component.item?.shipping_weight_unit) ||
            !active(component.item?.shipping_weight_verified)) issue('VERIFIED_SHIPPING_WEIGHT_REQUIRED');
    }
    try { priceRange(offer, choices); } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        issues.push({ code: 'PRICE_RANGE_EXCEEDED' });
    }
    return { ready: issues.length === 0, publication_enabled: await comboPublicationEnabled(transaction), revision: offer.revision, issues };
}

async function inventory(offer, transaction) {
    const ids = offer.components.flatMap(component => component.eligibleVariants.map(variant => variant.variant_id));
    const stocks = await InventoryStock.findAll({ where: { variant_id: ids },
        include: [{ model: InventoryLocation, as: 'location', attributes: ['id', 'name', 'location_type', 'is_active'] }],
        order: [['variant_id', 'ASC'], ['location_id', 'ASC']], transaction });
    const [balances, dedicated] = await Promise.all([
        readStockAvailability(models, stocks, transaction),
        ComboStockAllocation.findAll({ where: { combo_offer_id: offer.id }, transaction })
    ]);
    const byStock = new Map(dedicated.map(row => [String(row.stock_id), row]));
    return {
        revision: offer.revision,
        available_complete_combo_quantity: dedicated.some(row => Number(row.available_quantity) > 0) ? null : 0,
        purchasing_enabled: false,
        eligible_variant_ids: [...new Set(ids.map(String))],
        stock: balances.map(balance => ({
            stock_id: balance.stock.id, variant_id: balance.stock.variant_id, location: balance.stock.location,
            stock_active: balance.stock.is_active, physical_quantity: stockDecimal(balance.onHand),
            reserved_quantity: stockDecimal(balance.reserved), general_sellable_quantity: stockDecimal(balance.available),
            dedicated_quantity: byStock.get(String(balance.stock.id))?.available_quantity ?? '0.000',
            allocation_id: byStock.get(String(balance.stock.id))?.id ?? null
        }))
    };
}

module.exports = {
    identifier, fields, text, metadata, metadataFields, getOffer, getComponent, detail, mutate, create, list,
    products, variants, addComponent, reorderComponents, ordering, setVariants, duplicate, readiness, inventory,
    serializeComboImage
};
