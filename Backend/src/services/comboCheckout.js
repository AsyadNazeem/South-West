'use strict';

const sharp = require('sharp');
const independentInventory = require('./comboInventory');
const { readComboImage } = require('./comboOfferImages');
const { createComboOfferCatalogue } = require('./comboOfferCatalogue');
const { previewCombo, priceUnits, formatPrice, active } = require('./comboOfferPricing');
const { parseWeight, addLineWeight } = require('./shippingWeight');
const { parsePackagingWeight } = require('./comboCheckoutWeight');
const { stockQuantityUnits } = require('./gatewayStockReservationService');
const { readStockAvailability, stockDecimal } = require('./stockAvailability');
const { COMBO_CHECKOUT_BLOCKED } = require('./comboCartProtection');
const {
    comboCheckoutAdmitted,
    comboCardCheckoutAdmitted,
    verifyDisposableDatabase,
    verifyLocalComboDatabase,
    localComboRequested,
    deployedComboRequested,
    verifyDeployedComboDatabase
} = require('./comboCheckoutGate');

const error = (message, code) => Object.assign(new Error(message), { statusCode: 409, code });
const byId = (a, b) => a === b ? 0 : BigInt(a) < BigInt(b) ? -1 : 1;
const combinedStockError = () => error('There is insufficient dedicated stock for these combos at a single eligible location.', 'COMBO_STOCK_UNAVAILABLE');

function allowComboOrder(req, present, method) {
    if (!present) return;
    if (!comboCheckoutAdmitted(req)) throw error(COMBO_CHECKOUT_BLOCKED, 'COMBO_CHECKOUT_BLOCKED');
    if (method !== 'cash' && !(method === 'card' && comboCardCheckoutAdmitted(req))) throw error('Combo checkout currently supports Cash on Delivery only.', 'COMBO_PAYMENT_UNSUPPORTED');
}

function allocateComponentCents(amount, references) {
    const sum = references.reduce((total, reference) => total + reference, 0n);
    if (amount <= 0n || references.some(reference => !(reference > 0n)) || sum <= 0n) {
        throw error('Every selected combo component needs a valid standalone reference price.', 'COMBO_REFERENCE_PRICE_REQUIRED');
    }
    const quotas = references.map((reference, index) => ({
        index, cents: amount * reference / sum, remainder: amount * reference % sum
    }));
    const missing = Number(amount - quotas.reduce((total, quota) => total + quota.cents, 0n));
    const ranked = [...quotas].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
    for (const quota of ranked.slice(0, missing)) quota.cents++;
    return quotas.map(quota => quota.cents);
}

async function registeredComboLines(models, cartId, transaction) {
    const rows = await models.ComboCartLine.findAll({
        where: { cart_id: cartId },
        include: [{ model: models.ComboCartLineSelection, as: 'selections' }],
        order: [['id', 'ASC']], transaction
    });
    return rows.map(row => ({
        offerId: String(row.combo_offer_id), key: row.configuration_key, revision: row.revision, quantity: row.quantity,
        selections: row.selections.map(selection => ({ component_id: String(selection.component_id), variant_id: String(selection.variant_id) }))
    }));
}

async function prepareComboCheckout(models, lines, transaction) {
    const catalogue = createComboOfferCatalogue(models);
    const offers = new Map();
    const groups = [];
    let subtotal = 0n;
    let weight = 0;
    for (const line of lines) {
        if (!offers.has(line.offerId)) offers.set(line.offerId, await catalogue.cartCatalogueEntry(null, transaction, line.offerId));
        const row = offers.get(line.offerId);
        if (!row || row.offer.revision !== line.revision) {
            throw error('A combo has changed. Return to your cart and review the configuration.', 'STALE_COMBO_REVISION');
        }
        const { offer, included, choices } = row;
        const chosen = included.map((component, index) => choices[index].find(candidate =>
            line.selections.some(selection => selection.component_id === String(component.id) && selection.variant_id === String(candidate.variant_id))
        ));
        if (line.selections.length !== included.length || chosen.some(entry => !entry) ||
            !Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > 999) {
            throw error('A combo selection is no longer eligible. Return to your cart to edit it.', 'COMBO_CONFIGURATION_INVALID');
        }
        const pricing = await previewCombo(models, { ...offer.get(), components: included }, line.selections, transaction);
        const amount = priceUnits(pricing.configured_price);
        const references = pricing.components.map(component => priceUnits(component.reference_price));
        const allocated = allocateComponentCents(amount, references);
        const packaging = parsePackagingWeight(offer.packaging_weight, offer.packaging_weight_unit);
        if (!packaging) throw error('Combo packaging weight is invalid.');
        let unitWeight = packaging.milligrams;
        const components = [];
        for (const [index, component] of included.entries()) {
            const item = component.item;
            const variant = chosen[index].variant;
            const shipping = parseWeight(item.shipping_weight, item.shipping_weight_unit);
            if (!shipping || !active(item.shipping_weight_verified)) throw error('A combo product has no verified shipping weight.');
            unitWeight += shipping.milligrams;
            const warranty = item.warranty_id && await models.Warranty.findByPk(item.warranty_id, { transaction });
            components.push({
                component_id: String(component.id), eligible_id: String(chosen[index].id),
                item_id: String(item.id), variant_id: String(variant.id), name: item.item_name,
                variant_name: variant.variant_name, variant_sku: variant.variant_sku, attributes: variant.attributes, description: item.description,
                quantity: line.quantity, price_addition: pricing.components[index].price_addition,
                reference_price: formatPrice(references[index]), allocated_unit_price: formatPrice(allocated[index]),
                allocated_line_total: formatPrice(allocated[index] * BigInt(line.quantity)),
                unit_weight_mg: shipping.milligrams,
                warranty: active(warranty?.is_active) ? {
                    name: warranty.name, duration_value: warranty.duration_value, duration_unit: warranty.duration_unit,
                    description: warranty.description
                } : null
            });
        }
        const cover = row.images.find(image => image.position === 0);
        const total = amount * BigInt(line.quantity);
        const group = {
            combo_id: String(offer.id), key: line.key, revision: offer.revision, sku: offer.sku,
            name: offer.name, quantity: line.quantity, currency: 'LKR', base_price: pricing.base_price,
            unit_price: pricing.configured_price, line_total: formatPrice(total), packaging_weight: packaging,
            unit_weight_mg: unitWeight, shipment_weight_mg: addLineWeight(0, unitWeight, line.quantity),
            cover_image: cover ? { url: `/api/store/combo-offers/${offer.slug}/images/${cover.id}`, alt_text: cover.alt_text } : null,
            components
        };
        subtotal += total;
        if (subtotal >= 1000000000000000n) throw error('The combo subtotal exceeds the supported order amount.');
        weight = addLineWeight(weight, unitWeight, line.quantity);
        groups.push(group);
    }
    const independent = [...offers.values()][0]?.independentStock != null;
    return { groups, offers, subtotal: Number(formatPrice(subtotal)), weight, independent,
        indicativeStock: independent
            ? new Map([...offers].map(([id, row]) => [id, { available: row.independentStock }]))
            : [...offers.values()].flatMap(row => row.stock) };
}

function sourceComboStock(groups, rows) {
    if (rows instanceof Map) {
        independentInventory.checkAvailability(independentInventory.demandFor(groups), rows);
        return;
    }
    const locations = [...new Set(rows.map(row => String(row.location_id)))].sort(byId);
    const quantities = new Map();
    for (const group of groups) {
        for (const component of group.components) {
            quantities.set(component.eligible_id, (quantities.get(component.eligible_id) || 0) + group.quantity);
        }
    }
    for (const location of locations) {
        const atLocation = new Map(rows.filter(row => String(row.location_id) === location).map(row => [String(row.eligible_id), row]));
        if ([...quantities].every(([id, quantity]) => Number(atLocation.get(id)?.available_quantity) >= quantity)) return atLocation;
    }
    throw combinedStockError();
}

const comboVariantIds = prepared => prepared && !prepared.independent ? prepared.groups.flatMap(group => group.components.map(component => component.variant_id)) : [];

async function lockComboProducts(models, prepared, transaction) {
    if (!prepared) return;
    const components = prepared.groups.flatMap(group => group.components);
    const items = await models.Item.findAll({ where: { id: components.map(c => c.item_id) }, order: [['id', 'ASC']],
        transaction, lock: transaction.LOCK.SHARE });
    const variants = await models.ItemVariant.findAll({ where: { id: components.map(c => c.variant_id) }, order: [['id', 'ASC']],
        transaction, lock: transaction.LOCK.SHARE });
    const itemsById = new Map(items.map(item => [String(item.id), item]));
    const variantsById = new Map(variants.map(variant => [String(variant.id), variant]));
    for (const component of components) {
        const item = itemsById.get(component.item_id);
        const variant = variantsById.get(component.variant_id);
        if (!active(item?.is_active) || !active(variant?.is_active) || !active(item.shipping_weight_verified) ||
            parseWeight(item.shipping_weight, item.shipping_weight_unit)?.milligrams !== component.unit_weight_mg ||
            JSON.stringify(variant.attributes) !== JSON.stringify(component.attributes) ||
            item.item_name !== component.name || variant.variant_name !== component.variant_name || variant.variant_sku !== component.variant_sku) {
            throw error('A combo product changed during checkout. Review the updated quotation.', 'QUOTE_RECONFIRMATION_REQUIRED');
        }
    }
}

async function lockComboAllocations(models, prepared, stockRows, transaction) {
    if (!prepared) return null;
    if (localComboRequested()) {
        if (!prepared.independent) {
            throw error(
                'Local combo checkout requires independent inventory.',
                'COMBO_INDEPENDENT_INVENTORY_REQUIRED'
            );
        }

        await verifyLocalComboDatabase(models.sequelize, transaction);
    } else if (deployedComboRequested()) {
        if (!prepared.independent) {
            throw error(
                'Deployed combo checkout requires independent inventory.',
                'COMBO_INDEPENDENT_INVENTORY_REQUIRED'
            );
        }

        await verifyDeployedComboDatabase(
            models.sequelize,
            transaction
        );
    } else {
        await verifyDisposableDatabase(models.sequelize, transaction);
    }
    const offers = await models.ComboOffer.findAll({ where: { id: prepared.groups.map(group => group.combo_id) },
        order: [['id', 'ASC']], transaction, lock: transaction.LOCK.SHARE });
    for (const group of prepared.groups) {
        const offer = offers.find(row => String(row.id) === group.combo_id);
        if (offer?.status !== 'active' || offer.archived_at || offer.revision !== group.revision) {
            throw error('A combo changed during checkout. Review the updated configuration.', 'STALE_COMBO_REVISION');
        }
    }
    if (prepared.independent) {
        const demand = independentInventory.demandFor(prepared.groups);
        const stock = new Map();
        for (const id of demand.keys()) stock.set(id, await independentInventory.lockBalance(models, id, transaction));
        independentInventory.checkAvailability(demand, stock);
        return { demand, stock };
    }
    if (!stockRows.length) throw combinedStockError();
    const byStockId = new Map(stockRows.map(stock => [String(stock.id), stock]));
    const allocated = await models.ComboStockAllocation.findAll({
        where: {
            stock_id: stockRows.map(stock => stock.id),
            combo_offer_item_variant_id: prepared.groups.flatMap(group => group.components.map(component => component.eligible_id))
        },
        order: [['stock_id', 'ASC'], ['id', 'ASC']], transaction, lock: transaction.LOCK.UPDATE
    });
    const balances = await readStockAvailability(models, stockRows, transaction, { current: true });
    const validStock = new Set(balances.filter(balance => balance.valid).map(balance => String(balance.stock.id)));
    const sources = allocated.filter(allocation => validStock.has(String(allocation.stock_id))).map(allocation => {
        const stock = byStockId.get(String(allocation.stock_id));
        return { eligible_id: allocation.combo_offer_item_variant_id, location_id: stock.location_id,
            available_quantity: allocation.available_quantity, allocation, stock };
    });
    return sourceComboStock(prepared.groups, sources);
}

function comboQuoteFields(prepared, totalWeightMilligrams) {
    return prepared ? { combos: prepared.groups, shipmentWeight: totalWeightMilligrams } : {};
}

function comboQuoteSummary(prepared) {
    if (!prepared) return {};
    return {
        combo_subtotal: prepared.subtotal,
        combo_lines: prepared.groups.map(({ key, sku, name, cover_image, quantity, unit_price, line_total, components }) => ({
            key, reference: sku, name, cover_image, quantity, unit_price, line_total,
            components: components.map(({ name, variant_name, attributes }) => ({ name, variant_name, attributes }))
        }))
    };
}

async function saveComboOrder(models, order, prepared, sources, shipmentWeight, transaction, paymentMethod = 'cash') {
    if (!prepared) return;
    if (prepared.independent) {
        await independentInventory.createOrderStock(models, order, sources.demand, sources.stock, paymentMethod === 'card', transaction);
    }
    const locations = prepared.independent ? [] : await models.InventoryLocation.findAll({
        where: { id: [...new Set([...sources.values()].map(source => source.location_id))] },
        attributes: ['id', 'name'], transaction
    });
    const locationNames = new Map(locations.map(location => [String(location.id), location.name]));
    for (const group of prepared.groups) {
        const cover = prepared.offers.get(group.combo_id)?.images.find(image => image.position === 0);
        const file = cover && await readComboImage(cover.storage_key);
        const thumbnail = file && await sharp(file.path).resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 75 }).toBuffer().catch(() => null);
        const parent = await models.ComboOrderLine.create({ order_id: order.id, combo_reference: group.combo_id,
            configuration_key: group.key, revision: group.revision, quantity: group.quantity,
            snapshot: { ...group, components: undefined, cover_image: undefined,
                cover_thumbnail_webp: thumbnail?.length <= 135000 ? thumbnail.toString('base64') : null,
                order_shipment_weight_mg: shipmentWeight, ...(prepared.independent && { stock_model: 'independent' }) }
        }, { transaction });
        for (const component of group.components) {
            const orderItem = await models.OrderItem.create({ order_id: order.id, item_id: component.item_id,
                variant_id: component.variant_id, quantity: component.quantity, unit_price: component.allocated_unit_price,
                line_total: component.allocated_line_total, discount_amount: 0, tax_amount: 0 }, { transaction });
            await models.sequelize.query('UPDATE order_items SET order_combo_line_id = :groupId WHERE id = :itemId', {
                transaction, replacements: { groupId: parent.id, itemId: orderItem.id }
            });
            if (prepared.independent) {
                await models.ComboOrderComponent.create({
                    order_combo_line_id: parent.id, order_item_id: orderItem.id,
                    component_reference: component.component_id, snapshot: component
                }, { transaction });
                continue;
            }
            const { stock, allocation } = sources.get(component.eligible_id);
            const consumed = BigInt(group.quantity) * 1000n;
            const available = stockQuantityUnits(allocation.available_quantity) - consumed;
            const onHand = stockQuantityUnits(stock.quantity_on_hand) - consumed;
            if (available < 0n || onHand < 0n) throw combinedStockError();
            await allocation.update({ available_quantity: stockDecimal(available) }, { transaction });
            const card = paymentMethod === 'card';
            if (card) {
                await require('./comboCardReservations').reserveComponent({
                    models, order, parent, orderItem, stock, allocation, quantity: consumed, transaction
                });
            } else {
                await stock.update({ quantity_on_hand: stockDecimal(onHand) }, { transaction });
            }
            const movement = !card && await models.InventoryStockMovement.create({
                item_id: component.item_id, variant_id: component.variant_id, location_id: stock.location_id,
                movement_type: 'sale', quantity: group.quantity, reference_type: 'order', reference_id: order.id,
                notes: `Combo checkout ${order.order_number}, order item ${orderItem.id}`, created_by: null, created_at: new Date()
            }, { transaction });
            const event = await models.ComboStockAllocationEvent.create({
                allocation_id: allocation.id, event_type: 'decrease', operation_key: card ? `combo-card:reserve:${orderItem.id}:1` : `combo-sale:${order.id}:${orderItem.id}`,
                requested_quantity: stockDecimal(consumed), quantity_delta: stockDecimal(-consumed),
                quantity_after: stockDecimal(available), reason: card ? 'Card combo reservation' : 'COD combo sale'
            }, { transaction });
            await models.ComboOrderComponent.create({ order_combo_line_id: parent.id, order_item_id: orderItem.id,
                component_reference: component.component_id, snapshot: {
                    ...component, allocation_id: String(allocation.id), stock_id: String(stock.id),
                    location_id: String(stock.location_id), location_name: locationNames.get(String(stock.location_id)), movement_id: movement ? String(movement.id) : null, allocation_event_id: String(event.id)
                }
            }, { transaction });
        }
    }
}

async function orderHasCombos(models, orderId, transaction) {
    if (!models.ComboOrderLine) return false;
    try {
        return Boolean(await models.ComboOrderLine.count({ where: { order_id: orderId }, transaction }));
    } catch (failure) {
        if (failure.original?.code === 'ER_NO_SUCH_TABLE' && /\.order_combo_lines'/.test(failure.original.sqlMessage)) return false;
        throw failure;
    }
}

module.exports = {
    allowComboOrder, allocateComponentCents, registeredComboLines, prepareComboCheckout, sourceComboStock,
    comboVariantIds, lockComboProducts, lockComboAllocations, comboQuoteFields, comboQuoteSummary, saveComboOrder, orderHasCombos
};
