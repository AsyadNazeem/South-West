'use strict';

const {
    sequelize,
    Order,
    OrderItem,
    Customer,
    ReviewInvitation,
    ReviewInvitationItem
} = require('../models');

function getReviewDelayMs() {
    const hours = Number(
        process.env.REVIEW_EMAIL_DELAY_HOURS || 24
    );

    if (
        !Number.isFinite(hours) ||
        hours <= 0 ||
        hours > 720
    ) {
        throw new Error('Invalid review email delay');
    }

    return hours * 60 * 60 * 1000;
}

async function scheduleReviewInvitation(
    orderId,
    options = {}
) {
    if (process.env.REVIEW_EMAIL_ENABLED !== 'true') {
        return null;
    }

    async function schedule(transaction) {
        const order = await Order.findByPk(orderId, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });

        if (
            !order ||
            order.order_type !== 'online' ||
            order.status !== 'delivered' ||
            order.payment_status !== 'paid'
        ) {
            return null;
        }

        const customer = order.customer_id
            ? await Customer.findByPk(order.customer_id, {
                transaction
            })
            : null;

        const email = order.customer_email ||
            customer?.email;

        if (!email || !String(email).trim()) {
            return null;
        }

        const existing = await ReviewInvitation.findOne({
            where: { order_id: order.id },
            transaction
        });

        if (existing) {
            return existing;
        }

        const orderItems = await OrderItem.findAll({
            where: { order_id: order.id },
            attributes: ['item_id'],
            transaction
        });

        const itemIds = [
            ...new Set(
                orderItems
                    .filter(row => row.item_id != null)
                    .map(row => String(row.item_id))
            )
        ];

        if (!itemIds.length) {
            return null;
        }

        const invitation = await ReviewInvitation.create({
            order_id: order.id,
            status: 'pending',
            scheduled_at: new Date(
                Date.now() + getReviewDelayMs()
            ),
            attempt_count: 0
        }, { transaction });

        await ReviewInvitationItem.bulkCreate(
            itemIds.map(itemId => ({
                invitation_id: invitation.id,
                item_id: itemId
            })),
            { transaction }
        );

        return invitation;
    }

    if (options.transaction) {
        return schedule(options.transaction);
    }

    return sequelize.transaction(schedule);
}

module.exports = {
    scheduleReviewInvitation
};
