'use strict';

const { priceUnits, formatPrice } = require('./comboOfferPricing');

const read = record => typeof record?.toJSON === 'function' ? record.toJSON() : record;
const units = value => {
    const amount = priceUnits(value);
    if (amount === null) throw new Error('Invalid saved order amount.');
    return amount;
};
const missingTable = error => error.original?.code === 'ER_NO_SUCH_TABLE' &&
    /\.(?:order_combo_lines|order_combo_components)'/.test(error.original.sqlMessage);

async function groupOrders(records, { models = require('../models'), transaction, internal = false, images = true } = {}) {
    const orders = records.map(read);
    if (!orders.length || !models.ComboOrderLine) return orders;
    const orderIds = orders.map(order => order.id).filter(Boolean);
    if (!orderIds.length) return orders;
    let lines;
    try {
        lines = await models.ComboOrderLine.findAll({ where: { order_id: orderIds }, order: [['id', 'ASC']], transaction });
    } catch (error) {
        if (missingTable(error)) return orders;
        throw error;
    }
    if (!lines.length) return orders;
    const components = await models.ComboOrderComponent.findAll({
        where: { order_combo_line_id: lines.map(line => line.id) }, order: [['id', 'ASC']], transaction
    });
    const withOrders = new Map();
    const componentsByLine = new Map();
    for (const component of components) {
        const key = String(component.order_combo_line_id);
        if (!componentsByLine.has(key)) componentsByLine.set(key, []);
        componentsByLine.get(key).push(component);
    }
    for (const line of lines) {
        const key = String(line.order_id);
        if (!withOrders.has(key)) withOrders.set(key, []);
        withOrders.get(key).push(line);
    }

    return orders.map(order => {
        const groups = withOrders.get(String(order.id));
        if (!groups) return order;
        const orderItems = new Map((order.items || []).map(item => [String(item.id), item]));
        const grouped = groups.map(line => {
            const children = componentsByLine.get(String(line.id)) || [];
            const saved = line.snapshot;
            if (!saved || !children.length) throw new Error('Combo order snapshot is incomplete.');
            let amount = 0n;
            let physicalTotal = 0n;
            const included = children.map(child => {
                const value = child.snapshot;
                const orderItem = orderItems.get(String(child.order_item_id));
                if (!orderItem) throw new Error('A combo component is missing from the order projection.');
                orderItems.delete(String(child.order_item_id));
                amount += units(value.allocated_line_total);
                physicalTotal += units(orderItem.line_total);
                return {
                    name: value.name, description: value.description ?? null,
                    variant_name: value.variant_name, attributes: value.attributes,
                    quantity: value.quantity, unit_weight_mg: value.unit_weight_mg, warranty: value.warranty,
                    ...(internal ? {
                        order_item_id: String(child.order_item_id), item_id: value.item_id, variant_id: value.variant_id,
                        variant_sku: value.variant_sku, price_addition: value.price_addition,
                        allocated_unit_price: value.allocated_unit_price, allocated_line_total: value.allocated_line_total,
                        location_id: value.location_id, location_name: value.location_name ?? null
                    } : {})
                };
            });
            if (amount !== units(saved.line_total) || physicalTotal !== amount) {
                throw new Error('Combo order component amounts do not reconcile.');
            }
            const cover = saved.cover_thumbnail_webp;
            const coverImage = images && typeof cover === 'string' && cover.length <= 180000 && /^[A-Za-z0-9+/]+={0,2}$/.test(cover)
                ? 'data:image/webp;base64,' + cover : null;
            return {
                id: 'combo-' + line.id, type: 'combo', quantity: line.quantity,
                unit_price: saved.unit_price, line_total: saved.line_total, discount_amount: '0.00', tax_amount: '0.00',
                item: { item_name: saved.name, item_code: saved.sku }, components: included,
                cover_image: coverImage,
                shipment_weight_mg: saved.shipment_weight_mg,
                ...(internal ? { base_price: saved.base_price, packaging_weight: saved.packaging_weight,
                    unit_weight_mg: saved.unit_weight_mg, revision: line.revision, combo_reference: String(line.combo_reference) } : {})
            };
        });
        if (order.subtotal != null && order.discount_amount != null && order.total_amount != null) {
            const total = units(order.subtotal) - units(order.discount_amount) + units(order.tax_amount ?? 0) + units(order.shipping_amount ?? 0);
            if (total !== units(order.total_amount)) throw new Error('Saved combo order totals do not reconcile.');
        }
        return { ...order, items: [...orderItems.values(), ...grouped], has_combos: true };
    });
}

async function presentOrder(order, options) {
    return order ? (await groupOrders([order], options))[0] : order;
}

function variantDescription(component) {
    const attributes = Object.entries(component.attributes || {}).filter(([, value]) =>
        ['string', 'number', 'boolean'].includes(typeof value)
    ).map(([name, value]) => name.replace(/_/g, ' ') + ' ' + value);
    return [component.variant_name, ...attributes].filter(Boolean).join(' · ');
}

function emailOrderItems(items = [], { formatted = false } = {}) {
    return items.map(item => ({
        itemId: item.item_id,
        name: item.item?.item_name || 'Product',
        variantName: item.variant?.variant_name || '',
        quantity: item.quantity,
        ...(!formatted || item.type === 'combo' ? { unitPrice: item.unit_price } : {}),
        lineTotal: formatted ? 'LKR ' + formatPrice(units(item.line_total ?? 0)) : item.line_total,
        ...(item.type === 'combo' ? {
            combo: true, coverImage: item.cover_image,
            included: item.components.map(component => ({
                name: component.name, quantity: component.quantity, variant: variantDescription(component)
            }))
        } : {})
    }));
}

async function frozenComponentDetails(orderItemIds, models, transaction) {
    if (!models.ComboOrderComponent || !orderItemIds.length) return new Map();
    try {
        const rows = await models.ComboOrderComponent.findAll({ where: { order_item_id: orderItemIds }, transaction });
        return new Map(rows.map(row => [String(row.order_item_id), row.snapshot]));
    } catch (error) {
        if (missingTable(error)) return new Map();
        throw error;
    }
}

module.exports = { groupOrders, presentOrder, variantDescription, emailOrderItems, frozenComponentDetails };
