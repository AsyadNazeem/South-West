'use strict';

const { createHash } = require('node:crypto');
const { QueryTypes } = require('sequelize');
const { HttpError } = require('../utils/requestHelpers');

const maxQuantity = 4294967295;
const idOrder = (a, b) => BigInt(a) === BigInt(b) ? 0 : BigInt(a) < BigInt(b) ? -1 : 1;
const unavailable = () => Object.assign(new HttpError(409, 'There is insufficient independent stock for the requested combo quantities.'), {
    code: 'COMBO_STOCK_UNAVAILABLE', statusCode: 409
});
const empty = () => ({ onHand: 0, reserved: 0, available: 0 });
const read = (models, sql, replacements, transaction) =>
    models.sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT });
const write = (models, sql, replacements, transaction) =>
    models.sequelize.query(sql, { replacements, transaction });
const requestHash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');

async function enabled(sequelize, transaction) {
    if (typeof sequelize?.getDialect !== 'function') return false;
    const [row] = await sequelize.query(`SELECT COUNT(*) AS count FROM information_schema.TABLES
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN
        ('combo_inventory','combo_inventory_movements','combo_inventory_reservations')`, {
        type: QueryTypes.SELECT, transaction
    });
    const count = Number(row.count);
    if (count && count !== 3) throw new Error('Independent combo inventory schema is incomplete');
    return count === 3;
}

async function balances(models, ids, transaction) {
    if (!ids.length) return new Map();
    if (!await enabled(models.sequelize, transaction)) return null;
    const rows = await read(models, `SELECT combo_offer_id, quantity_on_hand, quantity_reserved
        FROM combo_inventory WHERE combo_offer_id IN (:ids)`, { ids }, transaction);
    return new Map(rows.map(row => [String(row.combo_offer_id), balance(row)]));
}

function balance(row) {
    const onHand = Number(row.quantity_on_hand);
    const reserved = Number(row.quantity_reserved);
    return { onHand, reserved, available: onHand - reserved };
}

function demandFor(groups) {
    const demand = new Map();
    for (const group of groups) {
        const id = String(group.combo_id);
        demand.set(id, (demand.get(id) ?? 0) + Number(group.quantity));
    }
    return new Map([...demand].sort(([left], [right]) => idOrder(left, right)));
}

function checkAvailability(demand, stock) {
    for (const [id, required] of demand) if ((stock.get(id)?.available ?? 0) < required) throw unavailable();
}

async function lockBalance(models, id, transaction) {
    const [row] = await read(models, `SELECT quantity_on_hand, quantity_reserved FROM combo_inventory
        WHERE combo_offer_id = :id FOR UPDATE`, { id }, transaction);
    return row ? balance(row) : null;
}

async function record(models, id, before, after, event, transaction) {
    await write(models, `INSERT INTO combo_inventory_movements
        (combo_offer_id, operation, operation_key, request_hash, previous_on_hand, resulting_on_hand,
         on_hand_change, previous_reserved, resulting_reserved, reserved_change, order_id, payment_id, actor_id, reason)
        VALUES (:id,:operation,:key,:hash,:beforeOnHand,:afterOnHand,:deltaOnHand,:beforeReserved,
         :afterReserved,:deltaReserved,:orderId,:paymentId,:actorId,:reason)`, {
        id, ...event, beforeOnHand: before.onHand, afterOnHand: after.onHand, deltaOnHand: after.onHand - before.onHand,
        beforeReserved: before.reserved, afterReserved: after.reserved, deltaReserved: after.reserved - before.reserved,
        orderId: event.orderId ?? null, paymentId: event.paymentId ?? null, actorId: event.actorId ?? null
    }, transaction);
}

async function change(models, id, before, onHand, reserved, event, transaction) {
    if (!Number.isSafeInteger(onHand) || onHand > maxQuantity || reserved < 0 || onHand < reserved) throw unavailable();
    const after = { onHand, reserved, available: onHand - reserved };
    await write(models, `UPDATE combo_inventory SET quantity_on_hand=:onHand,quantity_reserved=:reserved
        WHERE combo_offer_id=:id`, { id, onHand, reserved }, transaction);
    await record(models, id, before, after, event, transaction);
    return after;
}

async function initialize(models, id, actorId, transaction) {
    if (!await enabled(models.sequelize, transaction)) return;
    await write(models, 'INSERT INTO combo_inventory (combo_offer_id) VALUES (:id)', { id }, transaction);
    await record(models, id, empty(), empty(), {
        operation: 'initial', key: 'initial', hash: requestHash(['initial']), actorId, reason: 'Independent inventory initialized'
    }, transaction);
}

async function adjust(models, id, input, actorId) {
    const { operation, quantity, operation_key: key } = input;
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!['add','remove','set'].includes(operation) || !Number.isSafeInteger(quantity) || quantity > maxQuantity ||
        quantity < (operation === 'set' ? 0 : 1) || !reason || reason.length > 255 ||
        typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(key)) throw new HttpError(400, 'Invalid stock adjustment.');
    return models.sequelize.transaction(async transaction => {
        const offer = await models.ComboOffer.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!offer) throw new HttpError(404, 'Combo Offer not found.');
        if (!await balances(models, [id], transaction)) throw new HttpError(409, 'Independent combo inventory is not installed.');
        let before = await lockBalance(models, id, transaction);
        if (!before) {
            await initialize(models, id, actorId, transaction);
            before = empty();
        }
        const manualKey = 'manual:' + key;
        const hash = requestHash([operation, quantity, reason, String(actorId)]);
        const [existing] = await read(models, `SELECT request_hash FROM combo_inventory_movements
            WHERE combo_offer_id=:id AND operation_key=:key FOR UPDATE`, { id, key: manualKey }, transaction);
        if (existing) {
            if (existing.request_hash !== hash) throw new HttpError(409, 'Stock adjustment key was already used.');
            return before;
        }
        if (offer.status === 'archived') throw new HttpError(409, 'Archived offers cannot change stock.');
        const next = operation === 'set' ? quantity : before.onHand + (operation === 'add' ? quantity : -quantity);
        if (next < before.reserved || next > maxQuantity) throw new HttpError(409, 'Stock must cover reserved units and stay within the supported range.');
        return change(models, id, before, next, before.reserved, { operation, key: manualKey, hash, reason, actorId }, transaction);
    });
}

async function history(models, id, afterId, transaction) {
    return read(models, `SELECT id, operation, previous_on_hand, resulting_on_hand, on_hand_change, previous_reserved,
        resulting_reserved, reserved_change, reason, order_id, payment_id, actor_id, created_at
        FROM combo_inventory_movements WHERE combo_offer_id=:id AND id > :afterId ORDER BY id LIMIT 51`,
    { id, afterId }, transaction);
}

function orderEvent(order, operation, cycle = 0, paymentId = null) {
    const key = `order:${order.id}:${operation}:${cycle}`;
    return { operation, key, hash: requestHash([key]), orderId: order.id, paymentId, reason: `Combo order ${operation}` };
}

async function createOrderStock(models, order, demand, stock, card, transaction) {
    const payment = await models.Payment.findOne({ where: { order_id: order.id }, transaction });
    checkAvailability(demand, stock);
    for (const [id, quantity] of demand) {
        const before = stock.get(id);
        if (card) {
            await write(models, `INSERT INTO combo_inventory_reservations (order_id,combo_offer_id,quantity,status)
                VALUES (:orderId,:id,:quantity,'reserved')`, { orderId: order.id, id, quantity }, transaction);
        }
        await change(models, id, before, before.onHand - (card ? 0 : quantity),
            before.reserved + (card ? quantity : 0), orderEvent(order, card ? 'reserve' : 'sale', card ? 1 : 0, payment?.id), transaction);
    }
}

async function independentOrderDemand(models, order, transaction) {
    if (!models.ComboOrderLine) return null;
    const { orderHasCombos } = require('./comboCheckout');
    if (!await orderHasCombos(models, order.id, transaction)) return null;
    const lines = await models.ComboOrderLine.findAll({ where: { order_id: order.id }, transaction });
    const independent = lines.filter(line => line.snapshot?.stock_model === 'independent');
    if (!independent.length) return null;
    if (independent.length !== lines.length) throw new Error('Mixed combo inventory ownership');
    const items = await read(models, 'SELECT id FROM order_items WHERE order_id=:orderId AND order_combo_line_id IS NOT NULL',
        { orderId: order.id }, transaction);
    return {
        demand: demandFor(independent.map(line => ({ combo_id: line.combo_reference, quantity: line.quantity }))),
        componentIds: new Set(items.map(item => String(item.id)))
    };
}

async function prepareOrderStock(models, order, demand, { transaction, lock, allowReleased }) {
    if (!demand) return [];
    const result = [];
    for (const [id, quantity] of demand) {
        const stock = lock ? await lockBalance(models, id, transaction) : (await balances(models, [id], transaction))?.get(id);
        const [row] = await read(models, `SELECT quantity,status,cycle FROM combo_inventory_reservations
            WHERE order_id=:orderId AND combo_offer_id=:id ${lock ? 'FOR UPDATE' : ''}`,
        { orderId: order.id, id }, transaction);
        if (!stock || !row || Number(row.quantity) !== quantity || stock.available < 0 ||
            (row.status === 'reserved' ? stock.reserved < quantity :
                !(allowReleased && row.status === 'released' && stock.available >= quantity))) {
            return 'COMBO_INVENTORY_RECONCILIATION_REQUIRED';
        }
        const holds = await read(models, `SELECT quantity FROM combo_inventory_reservations
            WHERE combo_offer_id=:id AND status='reserved' ORDER BY order_id ${lock ? 'FOR UPDATE' : ''}`, { id }, transaction);
        if (holds.reduce((sum, hold) => sum + Number(hold.quantity), 0) !== stock.reserved) return 'COMBO_INVENTORY_RECONCILIATION_REQUIRED';
        result.push({ id, quantity, stock, row });
    }
    return result;
}

async function transitionOrderStock(models, order, prepared, operation, transaction) {
    if (!prepared.length) return;
    const payment = await models.Payment.findOne({ where: { order_id: order.id }, transaction });
    for (const { id, quantity, stock, row } of prepared) {
        if (operation === 'reserve' && row.status !== 'released') continue;
        const cycle = Number(row.cycle) + (operation === 'reserve' ? 1 : 0);
        const status = operation === 'reserve' ? 'reserved' : operation === 'release' ? 'released' : 'consumed';
        await change(models, id, stock, stock.onHand - (operation === 'sale' ? quantity : 0),
            stock.reserved + (operation === 'reserve' ? quantity : -quantity), orderEvent(order, operation, cycle, payment?.id), transaction);
        await write(models, `UPDATE combo_inventory_reservations SET status=:status,cycle=:cycle
            WHERE order_id=:orderId AND combo_offer_id=:id`, { status, cycle, orderId: order.id, id }, transaction);
    }
}

module.exports = { enabled, balances, empty, initialize, adjust, history, demandFor, checkAvailability, lockBalance,
    createOrderStock, independentOrderDemand, prepareOrderStock, transitionOrderStock };
