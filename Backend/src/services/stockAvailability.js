'use strict';

const { Op } = require('sequelize');
const { stockQuantityUnits } = require('./gatewayStockReservationService');

function stockDecimal(units) {
    const absolute = units < 0n ? -units : units;
    return `${units < 0n ? '-' : ''}${absolute / 1000n}.${String(absolute % 1000n).padStart(3, '0')}`;
}

function stockAvailability(stock, allocatedQuantity = '0') {
    const onHand = stockQuantityUnits(stock.quantity_on_hand ?? 0);
    const reserved = stockQuantityUnits(stock.quantity_reserved ?? 0);
    const allocated = stockQuantityUnits(allocatedQuantity);
    const available = onHand - reserved - allocated;
    return { onHand, reserved, allocated, available: available > 0n ? available : 0n, valid: available >= 0n };
}

// The Phase 3 additive migration may not have been applied to a local database.
function missingAllocationTable(error) {
    const databaseError = error.original ?? error.parent;
    return databaseError?.code === 'ER_NO_SUCH_TABLE' &&
        /\bcombo_stock_allocations['`]/i.test(databaseError.sqlMessage ?? databaseError.message ?? '');
}

async function withStockAvailabilitySql(query, sequelize, transaction) {
    if (await require('./comboInventory').enabled(sequelize, transaction)) return query(false);
    try {
        return await query(true);
    } catch (error) {
        if (!missingAllocationTable(error)) throw error;
        return query(false);
    }
}

function allocatedStockSql(alias, includeAllocations = true) {
    return includeAllocations
        ? `COALESCE((SELECT SUM(csa.available_quantity) FROM combo_stock_allocations csa WHERE csa.stock_id = ${alias}.id), 0)`
        : '0';
}

function availableStockSql(alias, includeAllocations = true) {
    return `(${alias}.quantity_on_hand - ${alias}.quantity_reserved - ${allocatedStockSql(alias, includeAllocations)})`;
}

// Locking reads bypass the transaction's older REPEATABLE READ snapshot. Only
// use them after acquiring the physical stock row locks.
async function readStockAvailability(models, stockRows, transaction, { current = false } = {}) {
    const ids = stockRows.map(stock => stock.id).filter(id => id != null);
    const byStock = new Map();
    if (ids.length && models.ComboStockAllocation) {
        const rows = await withStockAvailabilitySql(includeAllocations => includeAllocations
            ? models.ComboStockAllocation.findAll({
                attributes: current ? ['stock_id', 'available_quantity'] : [
                    'stock_id',
                    [models.sequelize.fn('SUM', models.sequelize.col('available_quantity')), 'available_quantity']
                ],
                where: { stock_id: { [Op.in]: ids } },
                raw: true,
                transaction,
                ...(current
                    ? { lock: transaction.LOCK.UPDATE, order: [['stock_id', 'ASC'], ['id', 'ASC']] }
                    : { group: ['stock_id'] })
            })
            : [], models.sequelize, transaction);
        for (const row of rows) {
            const key = String(row.stock_id);
            byStock.set(key, (byStock.get(key) ?? 0n) + stockQuantityUnits(row.available_quantity));
        }
    }
    return stockRows.map(stock => ({
        stock, ...stockAvailability(stock, stockDecimal(byStock.get(String(stock.id)) ?? 0n))
    }));
}

function availableByVariant(balances) {
    const totals = new Map();
    for (const { stock, available } of balances) {
        if (stock.variant_id == null) continue;
        const key = String(stock.variant_id);
        totals.set(key, (totals.get(key) ?? 0n) + available);
    }
    return new Map([...totals].map(([key, units]) => [key, Number(units) / 1000]));
}

function sumAvailable(balances) {
    return Number(balances.reduce((sum, row) => sum + row.available, 0n)) / 1000;
}

async function readOnlineAvailability(models, variantIds, { itemId, locationIds, transaction } = {}) {
    if (!variantIds.length || locationIds?.length === 0) return [];
    const stocks = await models.InventoryStock.findAll({
        attributes: ['id', 'variant_id', 'location_id', 'quantity_on_hand', 'quantity_reserved'],
        where: {
            variant_id: variantIds,
            ...(itemId != null && { item_id: itemId }),
            is_active: true,
            ...(locationIds && { location_id: { [Op.in]: locationIds } })
        },
        include: [{ model: models.InventoryLocation, as: 'location', attributes: [], required: true,
            where: { is_active: true, location_type: 'online' } }],
        order: [['variant_id', 'ASC'], ['location_id', 'ASC']],
        transaction
    });
    return readStockAvailability(models, stocks, transaction);
}

module.exports = {
    allocatedStockSql, availableStockSql, withStockAvailabilitySql, readOnlineAvailability, readStockAvailability,
    stockAvailability, stockDecimal, availableByVariant, sumAvailable
};
