'use strict';

const { QueryTypes } = require('sequelize');
const { stockDecimal } = require('./stockAvailability');
const { stockQuantityUnits: units } = require('./gatewayStockReservationService');
const { orderHasCombos } = require('./comboCheckout');

async function reserveComponent({ models, order, parent, orderItem, stock, allocation, quantity, transaction }) {
    const { sequelize } = models;
    const replacements = {
        order: order.id, item: orderItem.id, line: parent.id, allocation: allocation.id,
        stock: stock.id, location: stock.location_id, product: stock.item_id, variant: stock.variant_id,
        quantity: stockDecimal(quantity)
    };
    await stock.update({ quantity_reserved: stockDecimal(units(stock.quantity_reserved) + quantity) }, { transaction });
    await sequelize.query(`INSERT INTO order_stock_reservations (order_id, stock_id, quantity)
        VALUES (:order, :stock, :quantity)
        ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity)`, { transaction, replacements });
    await sequelize.query(`INSERT INTO combo_card_reservation_components
        (order_id, order_item_id, order_combo_line_id, reservation_id, allocation_id, stock_id, location_id, item_id, variant_id, quantity)
        SELECT :order, :item, :line, id, :allocation, :stock, :location, :product, :variant, :quantity
        FROM order_stock_reservations WHERE order_id = :order AND stock_id = :stock`, { transaction, replacements });
}

// Physical rows are already locked by the caller before any allocation locks.
async function readComponents({ models, order, prepared, transaction, lock, checkEligibility, allowGeneralRelease = false }) {
    if (!await orderHasCombos(models, order.id, transaction)) return [];
    const { sequelize } = models;
    const snapshots = await sequelize.query(`SELECT c.order_item_id, c.order_combo_line_id, c.component_reference,
        c.snapshot, l.combo_reference, i.quantity, i.item_id, i.variant_id
        FROM order_combo_components c JOIN order_combo_lines l ON l.id = c.order_combo_line_id
        JOIN order_items i ON i.id = c.order_item_id AND i.order_id = l.order_id AND i.order_combo_line_id = l.id
        WHERE l.order_id = :orderId`,
    { replacements: { orderId: order.id }, transaction, type: QueryTypes.SELECT });
    const rows = await sequelize.query(`SELECT * FROM combo_card_reservation_components
        WHERE order_id = :orderId ORDER BY stock_id, allocation_id, order_item_id ${lock ? 'FOR UPDATE' : ''}`,
    { replacements: { orderId: order.id }, transaction, type: QueryTypes.SELECT });

    if (!snapshots.length || rows.length !== snapshots.length || new Set(rows.map(row => String(row.location_id))).size !== 1) {
        return 'COMBO_RESERVATION_ATTRIBUTION_CONFLICT';
    }
    const byItem = new Map(snapshots.map(snapshot => [String(snapshot.order_item_id), snapshot]));
    const entries = new Map(prepared.map(entry => [String(entry.row.id), entry]));
    const byAllocation = new Map();
    for (const row of rows) {
        const snapshot = byItem.get(String(row.order_item_id));
        const entry = entries.get(String(row.reservation_id));
        const saved = typeof snapshot?.snapshot === 'string' ? JSON.parse(snapshot.snapshot) : snapshot?.snapshot;
        if (!entry || !saved || entry.row.status !== row.status ||
            ![
                [snapshot.order_combo_line_id, row.order_combo_line_id], [snapshot.item_id, row.item_id],
                [snapshot.variant_id, row.variant_id], [entry.stock.id, row.stock_id],
                [entry.stock.item_id, row.item_id], [entry.stock.variant_id, row.variant_id],
                [entry.stock.location_id, row.location_id], [saved.stock_id, row.stock_id],
                [saved.location_id, row.location_id], [saved.allocation_id, row.allocation_id],
                [saved.item_id, row.item_id], [saved.variant_id, row.variant_id]
            ].every(([left, right]) => String(left) === String(right)) ||
            units(row.quantity) <= 0n || units(row.quantity) !== units(snapshot.quantity)) {
            return 'COMBO_RESERVATION_ATTRIBUTION_CONFLICT';
        }
        entry.comboQuantity = (entry.comboQuantity ?? 0n) + units(row.quantity);
        if (entry.comboQuantity > entry.quantity) return 'COMBO_RESERVATION_ATTRIBUTION_CONFLICT';
        if (!byAllocation.has(String(row.allocation_id))) byAllocation.set(String(row.allocation_id), []);
        byAllocation.get(String(row.allocation_id)).push({ row, snapshot, saved, entry });
    }
    if (!checkEligibility) return rows.map(row => ({ row }));
    if (!allowGeneralRelease && rows.some(row => row.status === 'released')) {
        const fallback = await sequelize.query(`SELECT 1 FROM combo_card_general_release_events e
            JOIN combo_card_reservation_components c
              ON c.order_item_id = e.order_item_id AND c.conversion_number = e.conversion_number
            WHERE c.order_id = :orderId LIMIT 1`, {
            replacements: { orderId: order.id }, transaction, type: QueryTypes.SELECT
        });
        if (fallback.length) return 'COMBO_ALLOCATION_RECONCILIATION_REQUIRED';
    }
    const result = [];
    const location = await models.InventoryLocation.findByPk(rows[0].location_id, {
        transaction, ...(lock ? { lock: transaction.LOCK.SHARE } : {})
    });
    if (!location?.is_active || location.location_type !== 'online' ||
        rows.some(row => !entries.get(String(row.reservation_id)).stock.is_active)) {
        return 'COMBO_ALLOCATION_RECONCILIATION_REQUIRED';
    }
    const readCatalogue = async (model, ids) => model.findAll({
        where: { id: [...new Set(ids)] }, order: [['id', 'ASC']], transaction,
        ...(lock ? { lock: transaction.LOCK.SHARE } : {})
    });
    const items = await readCatalogue(models.Item, rows.map(row => row.item_id));
    const variants = await readCatalogue(models.ItemVariant, rows.map(row => row.variant_id));
    const itemsById = new Map(items.map(item => [String(item.id), item]));
    const variantsById = new Map(variants.map(variant => [String(variant.id), variant]));
    if (rows.some(row => !itemsById.get(String(row.item_id))?.is_active ||
        !variantsById.get(String(row.variant_id))?.is_active ||
        String(variantsById.get(String(row.variant_id)).item_id) !== String(row.item_id))) {
        return 'COMBO_ALLOCATION_RECONCILIATION_REQUIRED';
    }
    const offers = await models.ComboOffer.findAll({
        where: { id: [...new Set(snapshots.map(snapshot => snapshot.combo_reference))] },
        order: [['id', 'ASC']], transaction, ...(lock ? { lock: transaction.LOCK.SHARE } : {})
    });
    const offerById = new Map(offers.map(offer => [String(offer.id), offer]));
    for (const [id, contributions] of byAllocation) {
        const allocation = await models.ComboStockAllocation.findByPk(id, {
            transaction, ...(lock ? { lock: transaction.LOCK.UPDATE } : {})
        });
        const eligible = allocation && await models.ComboOfferItemVariant.findByPk(allocation.combo_offer_item_variant_id, {
            transaction, ...(lock ? { lock: transaction.LOCK.SHARE } : {})
        });
        const sourceMatches = allocation && contributions.every(({ row, snapshot }) => [
            [allocation.combo_offer_id, snapshot.combo_reference], [allocation.stock_id, row.stock_id],
            [allocation.variant_id, row.variant_id]
        ].every(([left, right]) => String(left) === String(right)));
        if (!sourceMatches) return 'COMBO_RESERVATION_ATTRIBUTION_CONFLICT';

        const valid = eligible?.is_enabled && contributions.every(({ snapshot, saved }) => {
            const offer = offerById.get(String(snapshot.combo_reference));
            return offer?.status === 'active' && !offer.archived_at &&
                String(eligible.id) === String(saved.eligible_id) &&
                String(eligible.combo_offer_item_id) === String(snapshot.component_reference);
        });
        if (!valid) {
            if (!allowGeneralRelease) return 'COMBO_ALLOCATION_RECONCILIATION_REQUIRED';
            for (const contribution of contributions) result.push({ ...contribution, generalRelease: allocation });
            continue;
        }
        const demand = contributions.reduce((sum, contribution) => sum + units(contribution.row.quantity), 0n);
        if (contributions.some(({ row }) => row.status === 'released') && units(allocation.available_quantity) < demand) {
            return 'COMBO_ALLOCATION_RECONCILIATION_REQUIRED';
        }
        for (const contribution of contributions) result.push({ ...contribution, allocation });
    }
    return result;
}

async function transitionComponents(models, components, status, transaction) {
    for (const { row, allocation, generalRelease } of components) {
        const conversion = Number(row.conversion_number) + (status === 'reserved' ? 1 : 0);
        if (allocation) {
            const quantity = units(row.quantity);
            const delta = status === 'reserved' ? -quantity : quantity;
            const balance = units(allocation.available_quantity) + delta;
            await allocation.update({ available_quantity: stockDecimal(balance) }, { transaction });
            await models.ComboStockAllocationEvent.create({
                allocation_id: allocation.id,
                event_type: status === 'reserved' ? 'decrease' : 'increase',
                operation_key: `combo-card:${status}:${row.order_item_id}:${conversion}`,
                requested_quantity: stockDecimal(quantity), quantity_delta: stockDecimal(delta),
                quantity_after: stockDecimal(balance), reason: `Card combo reservation ${status}`
            }, { transaction });
        }
        if (generalRelease) {
            await models.sequelize.query(`INSERT INTO combo_card_general_release_events
                (order_item_id, conversion_number, allocation_id, quantity, dedicated_quantity_after)
                VALUES (:item, :conversion, :allocation, :quantity, :balance)`, {
                replacements: { item: row.order_item_id, conversion, allocation: generalRelease.id,
                    quantity: row.quantity, balance: generalRelease.available_quantity }, transaction
            });
        }
        await models.sequelize.query(`UPDATE combo_card_reservation_components
            SET status = :status, conversion_number = :conversion WHERE order_item_id = :id`, {
            replacements: { status, conversion, id: row.order_item_id }, transaction
        });
    }
}

module.exports = { reserveComponent, readComponents, transitionComponents };
