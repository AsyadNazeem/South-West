'use strict';

const { findGuestOrder } = require('./orderDocumentController');
const { presentOrder } = require('../services/orderPresentation');

async function trackGuestOrder(req, res) {
    res.set('Cache-Control', 'private, no-store');
    const owned = await findGuestOrder(req);
    if (!owned) return res.status(404).json({ message: 'Order not found.' });
    const order = await presentOrder(owned);
    const deliveries = typeof owned.getDeliveries === 'function' ? await owned.getDeliveries() : [];
    return res.json({ data: {
        order_number: order.order_number, order_date: order.order_date, status: order.status,
        fulfillment_status: order.fulfillment_status, total_amount: order.total_amount,
        items: order.items.map(item => item.type === 'combo' ? item : {
            id: item.id, item: { item_name: item.item?.item_name }, variant: { variant_name: item.variant?.variant_name },
            quantity: item.quantity, unit_price: item.unit_price, line_total: item.line_total
        }),
        deliveries: deliveries.map(delivery => ({
            courier_name: delivery.courier_name, tracking_number: delivery.tracking_number,
            expected_delivery_date: delivery.expected_delivery_date, delivery_status: delivery.delivery_status
        }))
    } });
}

module.exports = { trackGuestOrder };
