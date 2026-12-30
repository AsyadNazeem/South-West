const { parseWeight } = require('../services/shippingWeight');
const { parsePackagingWeight } = require('../services/comboCheckoutWeight');
'use strict';

const models = require('../models');
const author = require('../services/comboOfferAuthoring');
const independentInventory = require('../services/comboInventory');
const { previewCombo } = require('../services/comboOfferPricing');
const { createComboStockAllocationService } = require('../services/comboStockAllocation');
const media = require('../services/comboOfferImages');
const { HttpError } = require('../utils/requestHelpers');

const { sequelize, ComboOfferImage, ComboOfferItemVariant, ComboStockAllocation, ComboStockAllocationEvent } = models;
const allocations = createComboStockAllocationService(models);
const disabled = (code, message) => Object.assign(new HttpError(409, message), { code });

function handle(work, status = 200) {
    return async (req, res, next) => {
        try {
            const result = await work(req, res, next);
            if (result !== undefined) return res.status(status).json(result);
        } catch (error) {
            if (error instanceof HttpError) {
                return res.status(error.status).json({
                    message: error.message, ...(error.code && { code: error.code }),
                    ...(error.revision !== undefined && { revision: error.revision })
                });
            }
            if (error.code === 'COMBO_ALLOCATION_DISABLED') return res.status(409).json({ code: error.code, message: error.message });
            if (error.code === 'INVALID_ALLOCATION_INPUT') return res.status(400).json({ code: error.code, message: error.message });
            if (['STOCK_NOT_FOUND', 'ALLOCATION_KEY_CONFLICT', 'INVALID_ALLOCATION_STATE', 'ALLOCATED_VARIANT_MISMATCH',
                'INELIGIBLE_COMBO_STOCK', 'INSUFFICIENT_COMBO_STOCK', 'INSUFFICIENT_ALLOCATION'].includes(error.code)) {
                return res.status(409).json({ code: error.code, message: error.message });
            }
            if (error.name === 'SequelizeUniqueConstraintError') {
                const field = Object.keys(error.fields ?? {}).find(key => ['sku', 'slug'].includes(key));
                return res.status(409).json({ message: field ? `Combo ${field.toUpperCase()} already exists.` : 'A conflicting combo record already exists.' });
            }
            if (error.name === 'SequelizeForeignKeyConstraintError') {
                return res.status(409).json({ message: 'The change conflicts with existing catalogue or allocation records.' });
            }
            if (error.original?.code === 'ER_NO_SUCH_TABLE' && /\bcombo_/.test(error.original.sqlMessage ?? '')) {
                return res.status(503).json({ message: 'Combo authoring schema is not installed.' });
            }
            console.error('Combo Offer administration failed:', error.name, error.original?.code);
            return res.status(500).json({ message: 'Combo Offer operation failed.' });
        }
    };
}

const data = value => ({ data: value });
const readDetail = (req, work) => sequelize.transaction(async transaction =>
    work(await author.detail(await author.getOffer(req.params.id, transaction), transaction), transaction));

function write(action, allowed, work, options) {
    return handle(async req => {
        author.fields(req.body, ['revision', ...allowed]);
        return data(await author.mutate(req, action, work.bind(null, req), options));
    });
}

async function imageFor(offer, value, transaction) {
    const image = await ComboOfferImage.findOne({
        where: { combo_offer_id: offer.id, id: author.identifier(value, 'image ID') }, transaction
    });
    if (!image) throw new HttpError(404, 'Combo image not found.');
    return image;
}

async function gallery(offer, transaction) {
    const rows = await ComboOfferImage.findAll({
        where: { combo_offer_id: offer.id }, order: [['position', 'ASC']], transaction
    });
    return rows.filter(row => row.position > 0);
}

async function assignGalleryPositions(rows, ids, actor, transaction) {
    // Use unused high slots while swapping unique positions. The parent lock
    // prevents concurrent edits and only final positions become visible.
    const offset = Math.max(0, ...rows.map(row => row.position)) + 1;
    for (const [index, id] of ids.entries()) {
        await rows.find(row => String(row.id) === id).update({ position: offset + index }, { transaction });
    }
    for (const [index, id] of ids.entries()) {
        await rows.find(row => String(row.id) === id).update({ position: index + 1, updated_by: actor }, { transaction });
    }
}

function parseSelections(body) {
    if (!Array.isArray(body.selections) || body.selections.length < 2 || body.selections.length > 5) {
        throw new HttpError(400, 'Select one variant for each of two to five components.');
    }
    return body.selections.map(row => {
        author.fields(row, ['component_id', 'variant_id']);
        return { component_id: author.identifier(row.component_id, 'component ID'), variant_id: author.identifier(row.variant_id, 'variant ID') };
    });
}

module.exports = {
    list: handle(req => author.list(req.query)),
    create: handle(async req => data(await author.create(req)), 201),
    get: handle(req => readDetail(req, async offer => data({
        ...offer, images: await Promise.all(offer.images.map(author.serializeComboImage))
    }))),
    update: write('COMBO_OFFER_UPDATED', author.metadataFields, async (req, offer, transaction) => {
        const changes = author.metadata(req.body);
        if (!Object.keys(changes).length) throw new HttpError(400, 'Supply at least one offer field.');
        await offer.update(changes, { transaction });
        return { audit: changes };
    }),
    duplicate: handle(async req => data(await author.duplicate(req)), 201),
    products: handle(req => author.products(req.query)),
    variants: handle(req => author.variants(req.params.itemId, req.query)),
    addComponent: write('COMBO_COMPONENT_ADDED', ['item_id'], async (req, offer, transaction) => {
        const component = await author.addComponent(offer, req.body.item_id, req.user.id, transaction);
        return { data: { component_id: component.id }, audit: { component_id: component.id, item_id: component.item_id } };
    }),
    removeComponent: write('COMBO_COMPONENT_REMOVED', [], async (req, offer, transaction) => {
        const component = await author.getComponent(offer, req.params.componentId, transaction);
        await ComboOfferItemVariant.destroy({ where: { combo_offer_item_id: component.id }, transaction });
        await component.destroy({ transaction });
        const remaining = await models.ComboOfferItem.findAll({
            where: { combo_offer_id: offer.id }, order: [['position', 'ASC']], transaction
        });
        await author.reorderComponents(offer, remaining.map(row => row.id), req.user.id, transaction);
        return { audit: { component_id: component.id } };
    }),
    reorderComponents: write('COMBO_COMPONENTS_REORDERED', ['component_ids'], async (req, offer, transaction) => ({
        audit: { component_ids: await author.reorderComponents(offer, req.body.component_ids, req.user.id, transaction) }
    })),
    setVariants: write('COMBO_VARIANTS_CONFIGURED', ['variants'], async (req, offer, transaction) => {
        const component = await author.getComponent(offer, req.params.componentId, transaction);
        await author.setVariants(offer, component, req.body.variants, req.user.id, transaction);
        return { audit: { component_id: component.id, variants: req.body.variants } };
    }),
    readiness: handle(req => readDetail(req, async (offer, transaction) => data(await author.readiness(offer, transaction)))),
    status: write('COMBO_STATUS_CHANGED', ['status'], async (req, offer, transaction) => {
        if (req.body.status === 'active') {
            const readiness = await author.readiness(
                await author.detail(offer, transaction),
                transaction
            );

            if (!readiness.publication_enabled) {
                throw disabled(
                    'COMBO_PUBLICATION_DISABLED',
                    'Combo Offer publication is disabled.'
                );
            }

            if (!readiness.ready) {
                throw new HttpError(
                    409,
                    'Complete all publication requirements first.'
                );
            }
        }
        if (!['draft', 'inactive', 'active'].includes(req.body.status) || (offer.status === 'active' && req.body.status !== 'inactive')) {
            throw new HttpError(400, 'Use draft or inactive status, or use the dedicated archive operation.');
        }
        await offer.update({ status: req.body.status }, { transaction });
        return { audit: { status: req.body.status } };
    }, { statusChange: true }),
    archive: write('COMBO_OFFER_ARCHIVED', [], async (req, offer, transaction) => {
        const stock = await independentInventory.balances(models, [offer.id], transaction);
        if (stock?.get(String(offer.id))?.onHand > 0) throw new HttpError(409, 'Reconcile combo stock before archiving the offer.');
        if (!stock && await ComboStockAllocation.count({
            where: { combo_offer_id: offer.id, available_quantity: { [models.Sequelize.Op.gt]: 0 } }, transaction
        })) throw new HttpError(409, 'Release unused allocations before archiving the offer.');
        await offer.update({ status: 'archived', archived_by: req.user.id, archived_at: new Date() }, { transaction });
        return { audit: { status: 'archived' } };
    }, { statusChange: true }),
    price: handle(req => {
        author.fields(req.body, ['selections']);
        const selections = parseSelections(req.body);
        return readDetail(req, async (offer, transaction) => {
            const preview = await previewCombo(models, offer, selections, transaction);
            const weights = offer.components.map(component => parseWeight(component.item?.shipping_weight, component.item?.shipping_weight_unit));
            const packaging = parsePackagingWeight(offer.packaging_weight, offer.packaging_weight_unit);
            return data({ ...preview, unit_shipping_weight_kg: packaging && weights.every(Boolean)
                ? (packaging.milligrams + weights.reduce((sum, weight) => sum + weight.milligrams, 0)) / 1000000 : null });
        });
    }),
    inventory: handle(req => readDetail(req, async (offer, transaction) => {
        const stock = await independentInventory.balances(models, [offer.id], transaction);
        if (stock) {
            const balance = stock.get(String(offer.id)) ?? independentInventory.empty();
            return data({ revision: offer.revision, stock_model: 'independent', balance,
                available_complete_combo_quantity: balance.available });
        }
        const inventory = await author.inventory(offer, transaction);
        if (req.query.variant_ids !== undefined) {
            const selected = [req.query.variant_ids].flat().map(value => author.identifier(value, 'variant ID'));
            if (selected.length < 2 || selected.length > 5 || new Set(selected).size !== selected.length) {
                throw new HttpError(400, 'Supply two to five distinct variant_ids.');
            }
            const configured = await allocations.configuredAvailability(offer.id, selected, {
                includeUnpublished: true, transaction
            });
            inventory.available_complete_combo_quantity = configured.available;
            inventory.locations = configured.locations;
        }
        return data(inventory);
    })),
    stockHistory: handle(async req => readDetail(req, async (offer, transaction) => {
        const afterId = req.query.after_id ?? '0';
        if (afterId !== '0') author.identifier(afterId, 'movement ID');
        if (!await independentInventory.balances(models, [offer.id], transaction)) {
            throw new HttpError(409, 'Independent combo inventory is not installed.');
        }
        const rows = await independentInventory.history(models, offer.id, afterId, transaction);
        return { data: rows.slice(0, 50), next_after_id: rows.length > 50 ? String(rows[49].id) : null };
    })),
    adjustStock: handle(async req => {
        author.fields(req.body, ['operation', 'quantity', 'reason', 'operation_key']);
        const id = author.identifier(req.params.id, 'combo ID');
        return data(await independentInventory.adjust(models, id, req.body, req.user.id));
    }),
    history: handle(async req => {
        const offer = await author.getOffer(req.params.id);
        const row = await ComboStockAllocation.findOne({
            where: { id: author.identifier(req.params.allocationId, 'allocation ID'), combo_offer_id: offer.id }
        });
        if (!row) throw new HttpError(404, 'Allocation not found in this Combo Offer.');
        const afterId = req.query.after_id ?? '0';
        if (afterId !== '0') author.identifier(afterId, 'event ID');
        const limit = Number(req.query.limit ?? 50);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, 'Invalid history limit.');
        const events = await allocations.readHistory(row.id, { afterId, limit });
        return { data: events, next_after_id: events.length === limit ? String(events.at(-1).id) : null };
    }),
    allocate: handle(async req => {
        if (await independentInventory.balances(models, [author.identifier(req.params.id, 'combo ID')])) {
            throw new HttpError(409, 'This offer uses independent combo stock.');
        }
        author.fields(req.body, ['operation', 'stock_id', 'eligible_variant_id', 'operation_key', 'quantity', 'reason']);
        if (!['allocate', 'increase', 'decrease', 'release'].includes(req.body.operation)) throw new HttpError(400, 'Unknown allocation operation.');
        if (req.body.operation === 'release' && Object.hasOwn(req.body, 'quantity')) {
            throw new HttpError(400, 'Release removes the unused balance and does not accept a quantity.');
        }
        const result = await allocations[req.body.operation]({
            comboOfferId: author.identifier(req.params.id, 'combo ID'), stockId: req.body.stock_id,
            eligibleVariantId: req.body.eligible_variant_id, quantity: req.body.quantity,
            operationKey: req.body.operation_key, reason: req.body.reason, actorId: req.user.id
        });
        return data(result);
    }),
    uploadImage: handle(async req => {
        try {
            author.fields(req.body, ['revision', 'role', 'alt_text']);
            if (!req.file || !['cover', 'gallery'].includes(req.body.role)) throw new HttpError(400, 'Provide an image and its cover or gallery role.');
            const altText = author.text(req.body.alt_text ?? null, 'Alternative text', 255, true);
            let previousKey;
            let uploaded;
            const result = await author.mutate(req, 'COMBO_IMAGE_UPLOADED', async (offer, transaction) => {
                const cover = req.body.role === 'cover';

                if (cover && !await media.validateCoverImage(req.file.relativePath)) {
                    throw new HttpError(
                        400,
                        'Cover image must have an exact 2:1 landscape aspect ratio and a minimum resolution of 800 x 400 pixels.'
                    );
                }

                let position = 0;
                if (cover) {
                    const previous = await ComboOfferImage.findOne({ where: { combo_offer_id: offer.id, position: 0 }, transaction });
                    if (previous) {
                        previousKey = previous.storage_key;
                        await previous.destroy({ transaction });
                    }
                } else {
                    const rows = await gallery(offer, transaction);
                    if (rows.length >= 9) throw new HttpError(409, 'The gallery supports up to nine images.');
                    position = Math.max(0, ...rows.map(row => row.position)) + 1;
                }
                uploaded = await ComboOfferImage.create({
                    combo_offer_id: offer.id, storage_key: req.file.relativePath, position, alt_text: altText,
                    created_by: req.user.id, updated_by: req.user.id
                }, { transaction });
                return { audit: { image_id: uploaded.id, role: req.body.role } };
            });
            if (previousKey) await media.removeUnreferencedComboImage(previousKey);
            return data({ ...result, image: await author.serializeComboImage(uploaded) });
        } catch (error) {
            if (req.file?.relativePath) await media.removeUnreferencedComboImage(req.file.relativePath);
            throw error;
        }
    }, 201),
    updateImage: write('COMBO_IMAGE_UPDATED', ['alt_text'], async (req, offer, transaction) => {
        const image = await imageFor(offer, req.params.imageId, transaction);
        await image.update({
            alt_text: author.text(req.body.alt_text, 'Alternative text', 255, true), updated_by: req.user.id
        }, { transaction });
        return { audit: { image_id: image.id, alt_text: image.alt_text } };
    }),
    selectCover: write('COMBO_COVER_SELECTED', [], async (req, offer, transaction) => {
        const image = await imageFor(offer, req.params.imageId, transaction);
        if (image.position === 0) return;

        if (!await media.validateCoverImage(image.storage_key)) {
            throw new HttpError(
                400,
                'Only 2:1 landscape images of at least 800 x 400 pixels can be used as the cover.'
            );
        }

        const cover = await ComboOfferImage.findOne({
            where: { combo_offer_id: offer.id, position: 0 }, transaction
        });
        const slot = image.position;
        if (cover) await cover.update({ position: 65535 }, { transaction });
        await image.update({ position: 0, updated_by: req.user.id }, { transaction });
        if (cover) await cover.update({ position: slot, updated_by: req.user.id }, { transaction });
        return { audit: { image_id: image.id, previous_cover_id: cover?.id ?? null } };
    }),
    reorderImages: write('COMBO_GALLERY_REORDERED', ['image_ids'], async (req, offer, transaction) => {
        const rows = await gallery(offer, transaction);
        const ids = author.ordering(req.body.image_ids, rows, 'gallery image');
        await assignGalleryPositions(rows, ids, req.user.id, transaction);
        return { audit: { image_ids: ids } };
    }),
    deleteImage: handle(async req => {
        author.fields(req.body, ['revision']);
        let key;
        const result = await author.mutate(req, 'COMBO_IMAGE_REMOVED', async (offer, transaction) => {
            const image = await imageFor(offer, req.params.imageId, transaction);
            key = image.storage_key;
            await image.destroy({ transaction });
            return { audit: { image_id: image.id } };
        });
        try {
            await media.removeUnreferencedComboImage(key);
        } catch (error) {
            console.error('Combo image cleanup deferred:', error.message);
        }
        return data(result);
    }),
    imageContent: handle(async (req, res, next) => {
        const offer = await author.getOffer(req.params.id);
        const image = await imageFor(offer, req.params.imageId);
        const file = await media.readComboImage(image.storage_key);
        if (!file) throw new HttpError(404, 'Combo image file not found.');
        res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
        res.type('image/webp').sendFile(file.path, { cacheControl: false }, error => {
            if (!error) return;
            if (res.headersSent) return next(error);
            return res.status(error.statusCode === 404 ? 404 : 500).json({ message: 'Combo image could not be served.' });
        });
    })
};
