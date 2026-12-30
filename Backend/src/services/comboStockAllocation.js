'use strict';

const { Op, QueryTypes, Transaction, UniqueConstraintError } = require('sequelize');
const { readStockAvailability, stockDecimal } = require('./stockAvailability');
const { stockQuantityUnits } = require('./gatewayStockReservationService');

const testDatabase = /^sw_combo_test_[0-9a-f]{16}$/;
const testSocket = /^\/(?:private\/)?tmp\/sw-combo-db\.[A-Za-z0-9]+\/mysql\.sock$/;

function allocationError(code, message) {
    return Object.assign(new Error(message), { code });
}

function id(value) {
    if (!['string', 'number', 'bigint'].includes(typeof value) ||
        (typeof value === 'number' && !Number.isSafeInteger(value)) ||
        !/^[1-9][0-9]{0,19}$/.test(String(value)) || BigInt(value) > 18446744073709551615n) {
        throw allocationError('INVALID_ALLOCATION_INPUT', 'A valid inventory or catalogue ID is required.');
    }
    return String(value);
}

function quantityUnits(value) {
    if (!['number', 'string', 'bigint'].includes(typeof value) || !/^[1-9][0-9]{0,11}$/.test(String(value))) {
        throw allocationError('INVALID_ALLOCATION_INPUT', 'Combo stock quantity must be a positive whole number.');
    }
    return stockQuantityUnits(value);
}

function createComboStockAllocationService(models) {
    const { sequelize, InventoryStock, InventoryLocation, ItemVariant, ComboStockAllocation, ComboStockAllocationEvent } = models;

    async function findEvent(operationKey, transaction) {
        return ComboStockAllocationEvent.findOne({
            where: { operation_key: operationKey },
            include: [{ model: ComboStockAllocation, as: 'allocation', required: true }],
            transaction
        });
    }

    async function change(eventType, input) {
        const database = sequelize.config.database;
        const socket = sequelize.options.dialectOptions?.socketPath;
        if (process.env.NODE_ENV !== 'test' || !testDatabase.test(database) || !testSocket.test(socket)) {
            throw allocationError('COMBO_ALLOCATION_DISABLED', 'Combo allocation is limited to disposable database tests.');
        }

        const stockId = id(input.stockId);
        const comboOfferId = id(input.comboOfferId);
        const eligibleVariantId = id(input.eligibleVariantId);
        const actorId = input.actorId == null ? null : id(input.actorId);
        const operationKey = input.operationKey;
        const reason = input.reason ?? null;
        const requested = eventType === 'release' ? null : quantityUnits(input.quantity);
        if (typeof operationKey !== 'string' || !/^[A-Za-z0-9:_-]{1,100}$/.test(operationKey) ||
            (reason !== null && (typeof reason !== 'string' || reason.length > 255))) {
            throw allocationError('INVALID_ALLOCATION_INPUT', 'A valid operation key and reason are required.');
        }

        function replay(event) {
            const allocation = event.allocation;
            const originalQuantity = event.requested_quantity == null ? null : stockQuantityUnits(event.requested_quantity);
            const originalActor = event.created_by == null ? null : String(event.created_by);
            if (event.event_type !== eventType || originalQuantity !== requested || originalActor !== actorId ||
                event.reason !== reason || String(allocation.stock_id) !== stockId ||
                String(allocation.combo_offer_id) !== comboOfferId ||
                String(allocation.combo_offer_item_variant_id) !== eligibleVariantId) {
                throw allocationError('ALLOCATION_KEY_CONFLICT', 'The operation key was already used for a different allocation change.');
            }
            return { event, replayed: true };
        }

        try {
            return await sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async transaction => {
                const [identity] = await sequelize.query(
                    'SELECT DATABASE() AS database_name, @@GLOBAL.skip_networking AS socket_only, @@GLOBAL.socket AS socket_path',
                    { type: QueryTypes.SELECT, transaction }
                );
                if (identity.database_name !== database || Number(identity.socket_only) !== 1 ||
                    identity.socket_path.replace(/^\/private/, '') !== socket.replace(/^\/private/, '')) {
                    throw allocationError('COMBO_ALLOCATION_DISABLED', 'A verified socket-only test server is required.');
                }

                // Location and variant edits, and paired transfers, take these
                // locks before stock. Lock the physical row before reading any balances.
                const reference = await InventoryStock.findByPk(stockId, {
                    attributes: ['id', 'variant_id', 'location_id'], transaction
                });
                if (!reference) throw allocationError('STOCK_NOT_FOUND', 'Inventory stock was not found.');
                await InventoryLocation.findByPk(reference.location_id, { attributes: ['id'], lock: transaction.LOCK.SHARE, transaction });
                if (reference.variant_id != null) {
                    await ItemVariant.findByPk(reference.variant_id, { attributes: ['id'], lock: transaction.LOCK.SHARE, transaction });
                }
                const stock = await InventoryStock.findByPk(stockId, { lock: transaction.LOCK.UPDATE, transaction });
                if (!stock || String(stock.variant_id) !== String(reference.variant_id) ||
                    String(stock.location_id) !== String(reference.location_id)) {
                    throw allocationError('STOCK_NOT_FOUND', 'The inventory stock row changed. Retry the allocation.');
                }

                const previous = await findEvent(operationKey, transaction);
                if (previous) return replay(previous);

                const allocation = await ComboStockAllocation.findOne({
                    where: { stock_id: stockId, combo_offer_id: comboOfferId },
                    transaction
                });
                const adding = eventType === 'allocate' || eventType === 'increase';
                if ((eventType === 'allocate') === Boolean(allocation)) {
                    throw allocationError('INVALID_ALLOCATION_STATE', 'Allocate a new balance or increase an existing balance.');
                }
                if (allocation && String(allocation.combo_offer_item_variant_id) !== eligibleVariantId) {
                    throw allocationError('ALLOCATED_VARIANT_MISMATCH', 'The variant does not match the allocation.');
                }

                const current = stockQuantityUnits(allocation?.available_quantity ?? '0');
                if (adding) {
                    const [eligible] = await sequelize.query(
                        `SELECT e.id
                         FROM combo_offer_item_variants e
                         JOIN combo_offers o ON o.id = e.combo_offer_id
                         JOIN item_variants v ON v.id = e.variant_id
                         JOIN items i ON i.id = e.item_id
                         JOIN inventory_locations l ON l.id = :locationId
                         WHERE e.id = :eligibleVariantId AND e.combo_offer_id = :comboOfferId
                           AND e.variant_id = :variantId AND e.item_id = :itemId
                           AND e.is_enabled AND v.is_active AND i.is_active
                           AND l.is_active AND l.location_type = 'online' AND o.status <> 'archived'
                         FOR UPDATE OF e, o`,
                        { replacements: { eligibleVariantId, comboOfferId, variantId: stock.variant_id,
                            itemId: stock.item_id, locationId: stock.location_id }, type: QueryTypes.SELECT, transaction }
                    );
                    if (!stock.is_active || !eligible) {
                        throw allocationError('INELIGIBLE_COMBO_STOCK', 'Stock must belong to an eligible active variant at an active online location.');
                    }
                    const [balance] = await readStockAvailability(models, [stock], transaction);
                    if (!balance.valid || requested > balance.available) {
                        throw allocationError('INSUFFICIENT_COMBO_STOCK', 'There is insufficient unallocated stock.');
                    }
                }
                const delta = adding ? requested : -(requested ?? current);
                const next = current + delta;
                if (next < 0n) throw allocationError('INSUFFICIENT_ALLOCATION', 'The change exceeds the unused allocation.');

                const quantity = stockDecimal(next);
                let updated = allocation;
                if (updated) {
                    await updated.update({ available_quantity: quantity, updated_by: actorId }, { transaction });
                } else {
                    updated = await ComboStockAllocation.create({
                        stock_id: stockId, combo_offer_id: comboOfferId, combo_offer_item_variant_id: eligibleVariantId,
                        variant_id: stock.variant_id, available_quantity: quantity, created_by: actorId, updated_by: actorId
                    }, { transaction });
                }
                const event = await ComboStockAllocationEvent.create({
                    allocation_id: updated.id, event_type: eventType, operation_key: operationKey,
                    requested_quantity: requested === null ? null : stockDecimal(requested),
                    quantity_delta: stockDecimal(delta), quantity_after: quantity, reason, created_by: actorId
                }, { transaction });
                return { event, replayed: false };
            });
        } catch (error) {
            if (error instanceof UniqueConstraintError) {
                const event = await findEvent(operationKey);
                if (event) return replay(event);
            }
            throw error;
        }
    }

    function readCatalogueStock(offerIds, transaction) {
        return sequelize.query(
            `SELECT DISTINCT a.combo_offer_id, e.id AS eligible_id, l.id AS location_id,
                    a.available_quantity
             FROM combo_stock_allocations a
             JOIN combo_offer_item_variants e ON e.id = a.combo_offer_item_variant_id AND e.is_enabled
             JOIN combo_offer_items c ON c.id = e.combo_offer_item_id AND c.combo_offer_id = a.combo_offer_id
             JOIN inventory_stock s ON s.id = a.stock_id AND s.is_active AND s.variant_id = e.variant_id AND s.item_id = c.item_id
             JOIN inventory_locations l ON l.id = s.location_id AND l.is_active AND l.location_type = 'online'
             WHERE a.combo_offer_id IN (:offerIds) AND a.available_quantity >= c.units_per_combo`,
            { replacements: { offerIds }, type: QueryTypes.SELECT, transaction }
        );
    }

    return {
        readCatalogueStock,
        allocate: input => change('allocate', input),
        increase: input => change('increase', input),
        decrease: input => change('decrease', input),
        release: input => change('release', input),
        readBalances: comboOfferId => ComboStockAllocation.findAll({
            where: { combo_offer_id: id(comboOfferId) }, order: [['stock_id', 'ASC']]
        }),
        readHistory: (allocationId, { afterId = '0', limit = 50 } = {}) => ComboStockAllocationEvent.findAll({
            where: { allocation_id: id(allocationId), id: { [Op.gt]: afterId === '0' ? '0' : id(afterId) } },
            order: [['id', 'ASC']], limit: Math.min(100, Math.max(1, Number.isInteger(limit) ? limit : 50))
        }),
        async configuredAvailability(comboOfferId, selectedVariantIds, { includeUnpublished = false, transaction } = {}) {
            if (!Array.isArray(selectedVariantIds) || selectedVariantIds.length < 2 || selectedVariantIds.length > 5) {
                return { available: 0, locations: [] };
            }
            const variants = new Set(selectedVariantIds.map(id));
            if (variants.size !== selectedVariantIds.length) {
                return { available: 0, locations: [] };
            }

            // Read eligibility and location balances together. Count complete
            // configurations at each location, then sum those independent pools.
            const rows = await sequelize.query(
                `SELECT c.id AS component_id, e.variant_id, l.id AS location_id, a.available_quantity
                 FROM combo_offers o
                 JOIN combo_offer_items c ON c.combo_offer_id = o.id
                 LEFT JOIN combo_offer_item_variants e
                     ON e.combo_offer_item_id = c.id AND e.is_enabled AND e.variant_id IN (:variants)
                     AND EXISTS (SELECT 1 FROM item_variants v JOIN items i ON i.id = v.item_id
                         WHERE v.id = e.variant_id AND v.is_active AND i.is_active)
                 LEFT JOIN combo_stock_allocations a ON a.combo_offer_item_variant_id = e.id AND a.available_quantity > 0
                 LEFT JOIN inventory_stock s ON s.id = a.stock_id AND s.is_active
                 LEFT JOIN inventory_locations l ON l.id = s.location_id AND l.is_active AND l.location_type = 'online'
                 WHERE o.id = :comboOfferId AND o.status IN (:statuses)
                 ORDER BY c.id, l.id`,
                { replacements: { comboOfferId: id(comboOfferId), variants: [...variants],
                    statuses: includeUnpublished ? ['draft', 'inactive', 'active'] : ['active'] },
                    type: QueryTypes.SELECT, transaction }
            );
            const componentSelections = new Map();
            const byLocation = new Map();
            for (const row of rows) {
                if (row.variant_id === null) return { available: 0, locations: [] };
                const componentId = String(row.component_id);
                const variantId = String(row.variant_id);
                if (componentSelections.has(componentId) && componentSelections.get(componentId) !== variantId) {
                    return { available: 0, locations: [] };
                }
                componentSelections.set(componentId, variantId);
                if (row.location_id === null) continue;
                const locationId = String(row.location_id);
                if (!byLocation.has(locationId)) byLocation.set(locationId, new Map());
                byLocation.get(locationId).set(componentId, Number(stockQuantityUnits(row.available_quantity) / 1000n));
            }
            if (componentSelections.size !== variants.size) return { available: 0, locations: [] };
            const locations = [];
            for (const [locationId, balances] of byLocation) {
                if (balances.size === variants.size) locations.push({ locationId, available: Math.min(...balances.values()) });
            }
            const available = locations.reduce((sum, location) => sum + location.available, 0);
            if (!Number.isSafeInteger(available)) throw new RangeError('Combo availability exceeds the safe integer range.');
            return { available, locations };
        }
    };
}

module.exports = { createComboStockAllocationService };
