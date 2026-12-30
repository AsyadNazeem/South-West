'use strict';

const { QueryTypes } = require('sequelize');

function units(value) {
    const text = String(value);
    if (!/^\d+(\.\d{1,3})?$/.test(text)) {
        throw new Error('INVALID_STOCK_QUANTITY');
    }
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * 1000n +
        BigInt(fraction.padEnd(3, '0'));
}

function decimal(value) {
    return `${value / 1000n}.${String(value % 1000n).padStart(3, '0')}`;
}

async function validateReservedBalance({
    sequelize, stock, transaction, floor = stock.quantity_reserved, lock = true
}) {
    const rows = await sequelize.query(`
        SELECT id, quantity
        FROM order_stock_reservations
        WHERE stock_id = :stockId
          AND status = 'reserved'
        ORDER BY id
        ${lock ? 'FOR UPDATE' : ''}
    `, {
        replacements: { stockId: stock.id },
        transaction,
        type: QueryTypes.SELECT,
        logging: false
    });

    let total = 0n;

    for (const row of rows) {
        const quantity = units(row.quantity);
        if (quantity <= 0n) return false;
        total += quantity;
    }

    return total <= units(floor);
}

async function prepareReservations({
    models, order, transaction, lock = true, verifyCatalog = false, allowReleased = false
}) {
    const {
        sequelize,
        InventoryStock,
        InventoryStockMovement,
        OrderItem
    } = models;

    const comboInventory = require('./comboInventory');
    const independent = await comboInventory.independentOrderDemand(models, order, transaction);
    const options = {
        transaction,
        type: QueryTypes.SELECT,
        logging: false
    };

    const reservations = await sequelize.query(`
        SELECT r.*, s.variant_id, s.location_id
        FROM order_stock_reservations r
        JOIN inventory_stock s ON s.id = r.stock_id
        WHERE r.order_id = :orderId
        ORDER BY s.variant_id, s.location_id, s.id
    `, {
        ...options,
        replacements: { orderId: order.id }
    });

    if (!reservations.length && !independent) {
        return 'STOCK_RESERVATIONS_MISSING';
    }

    const items = await OrderItem.findAll({
        where: { order_id: order.id },
        transaction,
        lock: lock ? transaction.LOCK.UPDATE : undefined
    });

    const expected = new Map();
    const allocated = new Map();
    const prepared = [];

    for (const item of items) {
        if (independent?.componentIds.has(String(item.id))) continue;
        if (verifyCatalog) {
            const catalogOptions = { transaction, lock: lock ? transaction.LOCK.SHARE : undefined };
            const product = await models.Item.findByPk(item.item_id, catalogOptions);
            const variant = await models.ItemVariant.findByPk(item.variant_id, catalogOptions);
            if (!product?.is_active || !variant?.is_active || String(variant.item_id) !== String(product.id)) {
                return 'RESERVED_PRODUCT_UNAVAILABLE';
            }
        }
        const key = `${item.item_id}:${item.variant_id}`;
        expected.set(key,
            (expected.get(key) || 0n) + units(item.quantity));
    }

    if (verifyCatalog) {
        const locationIds = [...new Set(reservations.map(row => String(row.location_id)))].sort();
        for (const locationId of locationIds) {
            const location = await models.InventoryLocation.findByPk(locationId, {
                transaction, lock: lock ? transaction.LOCK.SHARE : undefined
            });
            if (!location?.is_active || location.location_type !== 'online') return 'RESERVED_STOCK_UNAVAILABLE';
        }
    }

    for (const reservation of reservations) {
        const stock = await InventoryStock.findByPk(
            reservation.stock_id,
            { transaction, lock: lock ? transaction.LOCK.UPDATE : undefined }
        );

        if (!stock || !stock.is_active) {
            return 'RESERVED_STOCK_UNAVAILABLE';
        }
        if (verifyCatalog && String(stock.location_id) !== String(reservation.location_id)) {
            return 'RESERVED_STOCK_UNAVAILABLE';
        }

        const rows = await sequelize.query(`
            SELECT *
            FROM order_stock_reservations
            WHERE id = :id
            ${lock ? 'FOR UPDATE' : ''}
        `, {
            ...options,
            replacements: { id: reservation.id }
        });

        const row = rows[0];

        if (!row || (row.status !== 'reserved' && !(allowReleased && row.status === 'released')) ||
            String(row.order_id) !== String(order.id) ||
            String(row.stock_id) !== String(stock.id)) {
            return 'STOCK_RESERVATION_STATE_CONFLICT';
        }

        if (!(await validateReservedBalance({
            sequelize, stock, transaction, lock
        }))) {
            return 'STOCK_RESERVATION_AGGREGATE_CONFLICT';
        }

        const quantity = units(row.quantity);
        const onHand = units(stock.quantity_on_hand);
        const reserved = units(stock.quantity_reserved);

        if (quantity <= 0n || onHand < reserved ||
            (row.status === 'reserved' && reserved < quantity)) {
            return 'STOCK_RESERVATION_BALANCE_CONFLICT';
        }

        const key = `${stock.item_id}:${stock.variant_id}`;

        allocated.set(key,
            (allocated.get(key) || 0n) + quantity);

        prepared.push({
            row, stock, quantity, onHand, reserved
        });
    }

    if (expected.size !== allocated.size ||
        [...expected].some(([key, quantity]) =>
            allocated.get(key) !== quantity)) {
        return 'STOCK_RESERVATION_QUANTITY_MISMATCH';
    }

    const existingSales = await InventoryStockMovement.count({
        where: {
            reference_type: 'order',
            reference_id: order.id,
            movement_type: 'sale'
        },
        transaction
    });

    if (existingSales > 0) {
        return 'ORDER_STOCK_ALREADY_DEDUCTED';
    }

    const hasReleased = prepared.some(entry => entry.row.status === 'released');
    const { readComponents } = require('./comboCardReservations');
    const components = independent ? [] : await readComponents({ models, order, prepared, transaction, lock, checkEligibility: hasReleased });
    const independentStock = await comboInventory.prepareOrderStock(models, order, independent?.demand,
        { transaction, lock, allowReleased });
    if (typeof independentStock === 'string') return independentStock;
    if (independentStock.length) prepared.independent = { order, stock: independentStock };
    if (typeof components === 'string') return components;
    if (hasReleased || components.length) {
        const balances = await require('./stockAvailability').readStockAvailability(
            models, prepared.map(entry => entry.stock), transaction, { current: lock }
        );
        if (prepared.some((entry, index) => !balances[index].valid ||
            (entry.row.status === 'released' && balances[index].available < entry.quantity - (entry.comboQuantity ?? 0n)))) {
            return 'STOCK_RESERVATION_BALANCE_CONFLICT';
        }
    }
    prepared.comboComponents = components;
    return prepared;
}

async function reacquireReservations({ models, prepared, transaction }) {
    if (prepared.independent) await require('./comboInventory').transitionOrderStock(
        models, prepared.independent.order, prepared.independent.stock, 'reserve', transaction
    );
    const components = prepared.comboComponents ?? [];
    if (components.some(({ row }) => row.status === 'released')) {
        await require('./comboCardReservations').transitionComponents(
            models, components.filter(({ row }) => row.status === 'released'), 'reserved', transaction
        );
    }
    for (const { row, stock, reserved, quantity } of prepared) {
        if (row.status !== 'released') continue;
        await stock.update({ quantity_reserved: decimal(reserved + quantity) }, { transaction });
        await models.sequelize.query(`
            UPDATE order_stock_reservations SET status='reserved' WHERE id=:id AND status='released'`, {
            replacements: { id: row.id }, transaction, logging: false
        });
    }
}

async function consumeReservations({ models, order, transaction }) {
    const prepared = await prepareReservations({ models, order, transaction });
    if (typeof prepared === 'string') return prepared;
    const { sequelize, InventoryStockMovement } = models;
    for (const entry of prepared) {
        const { row, stock, quantity, onHand, reserved } = entry;

        await stock.update({
            quantity_on_hand: decimal(onHand - quantity),
            quantity_reserved: decimal(reserved - quantity)
        }, { transaction });

        await InventoryStockMovement.create({
            item_id: stock.item_id,
            variant_id: stock.variant_id,
            location_id: stock.location_id,
            movement_type: 'sale',
            quantity: decimal(quantity),
            reference_type: 'order',
            reference_id: order.id,
            notes: `Verified card payment ${order.order_number}`,
            created_by: null,
            created_at: new Date()
        }, { transaction });

        await sequelize.query(`
            UPDATE order_stock_reservations
            SET status = 'consumed'
            WHERE id = :id AND status = 'reserved'
        `, {
            replacements: { id: row.id },
            transaction,
            logging: false
        });
    }

    if (prepared.independent) await require('./comboInventory').transitionOrderStock(
        models, order, prepared.independent.stock, 'sale', transaction
    );
    await require('./comboCardReservations').transitionComponents(models, prepared.comboComponents, 'consumed', transaction);
    return null;
}

async function releaseReservations({
    models, order, transaction, requireComplete = false, allowGeneralRelease = false
}) {
    const { sequelize, InventoryStock, OrderItem } = models;

    const comboInventory = require('./comboInventory');
    const independent = await comboInventory.independentOrderDemand(models, order, transaction);
    const options = {
        transaction,
        type: QueryTypes.SELECT,
        logging: false
    };

    const reservations = await sequelize.query(`
        SELECT r.*, s.variant_id, s.location_id
        FROM order_stock_reservations r
        JOIN inventory_stock s ON s.id = r.stock_id
        WHERE r.order_id = :orderId
        ORDER BY s.variant_id, s.location_id, s.id
    `, {
        ...options,
        replacements: { orderId: order.id }
    });

    const prepared = [];
    const allocated = new Map();

    if (requireComplete && !reservations.length && !independent) {
        throw new Error('STOCK_RESERVATIONS_MISSING');
    }

    for (const reservation of reservations) {
        const stock = await InventoryStock.findByPk(
            reservation.stock_id,
            { transaction, lock: transaction.LOCK.UPDATE }
        );

        const rows = await sequelize.query(`
            SELECT *
            FROM order_stock_reservations
            WHERE id = :id
            FOR UPDATE
        `, {
            ...options,
            replacements: { id: reservation.id }
        });

        const row = rows[0];

        if (!stock || !row ||
            row.status !== 'reserved' ||
            String(row.order_id) !== String(order.id) ||
            String(row.stock_id) !== String(stock.id)) {
            throw new Error('RESERVATION_RELEASE_CONFLICT');
        }

        if (!(await validateReservedBalance({
            sequelize, stock, transaction
        }))) {
            throw new Error('RESERVATION_AGGREGATE_CONFLICT');
        }

        const quantity = units(row.quantity);
        const reserved = units(stock.quantity_reserved);

        if (quantity <= 0n || reserved < quantity || units(stock.quantity_on_hand) < reserved) {
            throw new Error('RESERVATION_BALANCE_CONFLICT');
        }

        const key = `${stock.item_id}:${stock.variant_id}`;
        allocated.set(key, (allocated.get(key) || 0n) + quantity);
        prepared.push({ row, stock, quantity, reserved });
    }

    if (requireComplete || independent) {
        const items = await OrderItem.findAll({
            where: { order_id: order.id },
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        const expected = new Map();
        for (const item of items) {
            if (independent?.componentIds.has(String(item.id))) continue;
            const key = `${item.item_id}:${item.variant_id}`;
            expected.set(key, (expected.get(key) || 0n) + units(item.quantity));
        }
        if (expected.size !== allocated.size ||
            [...expected].some(([key, quantity]) => allocated.get(key) !== quantity)) {
            throw new Error('STOCK_RESERVATION_QUANTITY_MISMATCH');
        }
    }

    const { readComponents, transitionComponents } = require('./comboCardReservations');
    const components = independent ? [] : await readComponents({ models, order, prepared, transaction, lock: true, checkEligibility: true, allowGeneralRelease });
    const independentStock = await comboInventory.prepareOrderStock(models, order, independent?.demand,
        { transaction, lock: true, allowReleased: false });
    if (typeof independentStock === 'string') return independentStock;
    if (typeof components === 'string') return components;
    if (components.length) {
        const balances = await require('./stockAvailability').readStockAvailability(
            models, prepared.map(entry => entry.stock), transaction, { current: true }
        );
        if (balances.some(balance => !balance.valid)) return 'COMBO_ALLOCATION_RECONCILIATION_REQUIRED';
    }

    for (const entry of prepared) {
        const { row, stock, quantity, reserved } = entry;

        await stock.update({
            quantity_reserved: decimal(reserved - quantity)
        }, { transaction });

        await sequelize.query(`
            UPDATE order_stock_reservations
            SET status = 'released'
            WHERE id = :id AND status = 'reserved'
        `, {
            replacements: { id: row.id },
            transaction,
            logging: false
        });
    }
    await comboInventory.transitionOrderStock(models, order, independentStock, 'release', transaction);
    await transitionComponents(models, components, 'released', transaction);
    return null;
}

module.exports = {
    prepareReservations,
    reacquireReservations,
    consumeReservations,
    releaseReservations,
    validateReservedBalance,
    stockQuantityUnits: units
};
