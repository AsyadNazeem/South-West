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

async function consumeReservations({
    models, order, transaction
}) {
    const {
        sequelize,
        InventoryStock,
        InventoryStockMovement,
        OrderItem
    } = models;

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
        ORDER BY s.variant_id, s.location_id
    `, {
        ...options,
        replacements: { orderId: order.id }
    });

    if (!reservations.length) {
        return 'STOCK_RESERVATIONS_MISSING';
    }

    const items = await OrderItem.findAll({
        where: { order_id: order.id },
        transaction,
        lock: transaction.LOCK.UPDATE
    });

    const expected = new Map();
    const allocated = new Map();
    const prepared = [];

    for (const item of items) {
        const key = `${item.item_id}:${item.variant_id}`;
        expected.set(key,
            (expected.get(key) || 0n) + units(item.quantity));
    }

    for (const reservation of reservations) {
        const stock = await InventoryStock.findByPk(
            reservation.stock_id,
            { transaction, lock: transaction.LOCK.UPDATE }
        );

        if (!stock || !stock.is_active) {
            return 'RESERVED_STOCK_UNAVAILABLE';
        }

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

        if (!row || row.status !== 'reserved' ||
            String(row.order_id) !== String(order.id) ||
            String(row.stock_id) !== String(stock.id)) {
            return 'STOCK_RESERVATION_STATE_CONFLICT';
        }

        const quantity = units(row.quantity);
        const onHand = units(stock.quantity_on_hand);
        const reserved = units(stock.quantity_reserved);

        if (quantity <= 0n ||
            reserved < quantity ||
            onHand < reserved) {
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

    // All validations must pass before any mutation.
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

    return null;
}

async function releaseReservations({
    models, order, transaction
}) {
    const { sequelize, InventoryStock } = models;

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
        ORDER BY s.variant_id, s.location_id
    `, {
        ...options,
        replacements: { orderId: order.id }
    });

    const prepared = [];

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

        const quantity = units(row.quantity);
        const reserved = units(stock.quantity_reserved);

        if (quantity <= 0n || reserved < quantity) {
            throw new Error('RESERVATION_BALANCE_CONFLICT');
        }

        prepared.push({ row, stock, quantity, reserved });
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
}

module.exports = {
    consumeReservations,
    releaseReservations
};
