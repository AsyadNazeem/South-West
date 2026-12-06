'use strict';

const { QueryTypes, Op } = require('sequelize');
const { Item, ItemVariant, ItemPrice, ItemPaymentPrice, sequelize } = require('../models');
const { getProductsWithValidImages } = require('../utils/productStockHistory');
const campaignService = require('./discountCampaignService');
const { resolveCatalogOffers } = require('./customerPricingService');

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const tokenPattern = new RegExp('^([a-z0-9]+(?:-[a-z0-9]+)*)-(' + uuid + ')$', 'i');
const uuidPattern = new RegExp('^' + uuid + '$', 'i');
const MAX_REPLACEMENT_HOPS = 32;
const attributes = ['id', 'slug', 'public_id', 'is_active', 'item_name', 'category_id', 'brand_id'];

function conflict(message) {
    return Object.assign(new Error(message), { status: 409 });
}

async function rememberUrl(item, transaction) {
    await sequelize.query(`INSERT INTO product_url_history (public_id, slug, created_at)
        VALUES (:public_id, :slug, CURRENT_TIMESTAMP)
        ON DUPLICATE KEY UPDATE created_at = product_url_history.created_at`,
    { replacements: { public_id: item.public_id, slug: item.slug }, transaction });
}

async function allocateSlug(name, transaction, id) {
    const base = name.trim().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
        .slice(0, 180).replace(/-+$/g, '') || 'product';
    let slug = base;
    for (let suffix = 2; ; suffix++) {
        const row = await Item.findOne({ where: { slug }, attributes: ['id'], transaction });
        if (!row || String(row.id) === String(id)) return slug;
        slug = base + '-' + suffix;
    }
}

async function retirement(publicId, transaction) {
    const [row] = await sequelize.query(
        'SELECT replacement_public_id FROM product_url_retirements WHERE public_id=:publicId',
        { replacements: { publicId }, type: QueryTypes.SELECT, transaction });
    return row;
}

// Resolve the same exact variant offers as the storefront, within the
// existing URL lifecycle transaction. Out-of-stock offers remain visible.
async function visiblePrice(item, transaction) {
    const now = new Date();
    const images = await getProductsWithValidImages([item.id], transaction);
    if (!images.has(String(item.id))) return null;
    const variants = await ItemVariant.findAll({
        where: { item_id: item.id, is_active: true },
        attributes: ['id', 'item_id', 'is_active'], transaction,
    });
    const offers = await resolveCatalogOffers({ ItemPrice, ItemPaymentPrice, Op, ...campaignService },
        { items: [item], variants, now, transaction });
    const minimum = Math.min(...[...offers.values()].map(offer => offer.final_price));
    return Number.isFinite(minimum) ? minimum : null;
}

async function lockRetirementGraph(transaction) {
    const [row] = await sequelize.query(
        'SELECT id FROM product_url_lifecycle_lock WHERE id=1 FOR UPDATE',
        { type: QueryTypes.SELECT, transaction }
    );

    if (!row) {
        throw new Error('Product lifecycle lock is missing');
    }
}

async function validateReplacementDepth(publicId, transaction) {
    const visited = new Set([publicId.toLowerCase()]);
    let frontier = [publicId.toLowerCase()];

    for (let depth = 0; frontier.length; depth++) {
        const predecessors = [];

        // Bound individual query size for large predecessor groups.
        for (let start = 0; start < frontier.length; start += 500) {
            const ids = frontier.slice(start, start + 500);

            const rows = await sequelize.query(
                `SELECT public_id FROM product_url_retirements
                 WHERE replacement_public_id IN (:ids)`,
                {
                    replacements: { ids },
                    type: QueryTypes.SELECT,
                    transaction
                }
            );

            predecessors.push(...rows);
        }

        if (!predecessors.length) return;

        if (depth + 1 >= MAX_REPLACEMENT_HOPS) {
            throw conflict(
                'Replacement would exceed maximum product replacement depth'
            );
        }

        const next = [];

        for (const row of predecessors) {
            const id = row.public_id.toLowerCase();

            if (!uuidPattern.test(id) || visited.has(id)) {
                throw conflict('Invalid historical replacement relationship');
            }

            visited.add(id);
            next.push(id);
        }

        frontier = next;
    }
}

async function retireItem(id, replacementId, actor) {
    if (replacementId != null && (typeof replacementId !== 'string' || !uuidPattern.test(replacementId))) throw conflict('Invalid replacement public ID');
    await sequelize.transaction({
        isolationLevel: 'READ COMMITTED'
    }, async transaction => {
        await lockRetirementGraph(transaction);

        const where = replacementId ? { [Op.or]: [{ id }, { public_id: replacementId }] } : { id };
        const rows = await Item.findAll({ where, attributes, order: [['id','ASC']], lock: true, transaction });
        const item = rows.find(row => String(row.id) === String(id));
        if (!item) throw Object.assign(new Error('Item not found'), { status: 404 });
        if (await retirement(item.public_id, transaction)) throw conflict('This product is already retired');
        if (replacementId) {
            const target = rows.find(row => row.public_id.toLowerCase() === replacementId.toLowerCase());
            if (!target || String(target.id) === String(id) || !target.is_active ||
                await retirement(target.public_id, transaction) || !await visiblePrice(target, transaction)) {
                throw conflict('Choose a different eligible replacement product');
            }

            await validateReplacementDepth(
                item.public_id,
                transaction
            );
        }
        await rememberUrl(item, transaction);
        await sequelize.query(`INSERT INTO product_url_retirements
            (public_id,replacement_public_id,retired_by,retired_at)
            VALUES (:publicId,:replacementId,:actor,CURRENT_TIMESTAMP)`,
        { replacements: {publicId:item.public_id, replacementId, actor}, transaction });
        await item.update({is_active:false}, { transaction });
    });
}

async function resolveInTransaction(token, transaction) {
    const [, slug, publicId] = tokenPattern.exec(token);
    const item = await Item.findOne({ where:{public_id: publicId}, attributes, transaction });
    const canonical = item && item.slug + '-' + item.public_id;
    if (token !== canonical) {
        const [known] = await sequelize.query(
            'SELECT slug, public_id FROM product_url_history WHERE public_id=:publicId AND slug=:slug',
            {replacements:{publicId,slug}, type:QueryTypes.SELECT, transaction});
        if (!known || known.slug + '-' + known.public_id !== token) return {status:404};
    }
    const removed = await retirement(publicId, transaction);
    let target = item;

    if (removed) {
        const visited = new Set([publicId.toLowerCase()]);
        let record = removed;

        for (let hops = 0; ; hops++) {
            if (!record.replacement_public_id) {
                return {status:410};
            }

            const nextId = record.replacement_public_id.toLowerCase();

            if (hops >= MAX_REPLACEMENT_HOPS || visited.has(nextId)) {
                throw new Error('Invalid product replacement chain');
            }

            if (!uuidPattern.test(nextId)) {
                throw new Error('Invalid replacement public identity');
            }

            visited.add(nextId);

            const nextRetirement = await retirement(nextId, transaction);

            if (nextRetirement) {
                record = nextRetirement;
                continue;
            }

            target = await Item.findOne({
                where:{public_id:nextId},
                attributes,
                transaction
            });

            if (!target) {
                throw new Error('Product replacement record is missing');
            }

            break;
        }
    }

    // Temporary ineligibility is not permanent retirement.
    const price = target?.is_active && await visiblePrice(target, transaction);
    if (!price) return {status:404};
    const path = '/product/' + target.slug + '-' + target.public_id;
    if (removed || token !== canonical) return {status:301, path};
    return {status:200, path, name:target.item_name, price};
}

function resolveToken(token) {
    if (typeof token !== 'string' || token.length > 228 || !tokenPattern.test(token)) return Promise.resolve({status:404});
    return sequelize.transaction({isolationLevel:'REPEATABLE READ'}, tx => resolveInTransaction(token, tx));
}

module.exports = { allocateSlug, rememberUrl, retirement, retireItem, resolveToken };
