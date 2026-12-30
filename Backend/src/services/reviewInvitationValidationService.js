'use strict';

const {
    Order,
    OrderItem,
    Item,
    ProductReview,
    ReviewInvitation,
    ReviewInvitationItem
} = require('../models');

const {
    hashReviewToken,
    verifyReviewToken
} = require('./reviewTokenService');

class ReviewInvitationError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.name = 'ReviewInvitationError';
        this.status = status;
    }
}

async function validateReviewInvitation(
    token,
    options = {}
) {
    let hash;

    try {
        hash = hashReviewToken(token);
    } catch {
        throw new ReviewInvitationError(
            'Invalid review invitation.', 404
        );
    }

    const transaction = options.transaction;

    const query = transaction
        ? { transaction, logging: false }
        : { logging: false };

    const candidate = await ReviewInvitationItem.findOne({
        where: { token_hash: hash },
        ...query
    });

    if (!candidate) {
        throw new ReviewInvitationError(
            'Invalid review invitation.', 404
        );
    }

    const invitation = await ReviewInvitation.findByPk(
        candidate.invitation_id,
        query
    );

    if (!invitation) {
        throw new ReviewInvitationError(
            'Invalid review invitation.', 404
        );
    }

    const lockQuery = transaction
        ? {
            transaction,
            lock: transaction.LOCK.UPDATE,
            logging: false
        }
        : { logging: false };

    // Lock the order before locking invitation records.
    const order = await Order.findByPk(
        invitation.order_id,
        lockQuery
    );

    const invitationItem =
        await ReviewInvitationItem.findByPk(
            candidate.id,
            lockQuery
        );

    if (
        !invitationItem ||
        !verifyReviewToken(
            token,
            invitationItem.token_hash
        )
    ) {
        throw new ReviewInvitationError(
            'Invalid review invitation.', 404
        );
    }

    if (
        !invitationItem.expires_at ||
        new Date(invitationItem.expires_at).getTime()
            <= Date.now()
    ) {
        throw new ReviewInvitationError(
            'This review invitation has expired.', 410
        );
    }

    if (
        invitationItem.reviewed_at ||
        invitationItem.review_id
    ) {
        throw new ReviewInvitationError(
            'This product has already been reviewed.', 409
        );
    }

    if (
        !order ||
        order.order_type !== 'online' ||
        order.status !== 'delivered' ||
        order.payment_status !== 'paid'
    ) {
        throw new ReviewInvitationError(
            'This purchase is no longer eligible for review.',
            410
        );
    }

    const purchasedItem = await OrderItem.findOne({
        where: {
            order_id: order.id,
            item_id: invitationItem.item_id
        },
        ...query
    });

    if (!purchasedItem) {
        throw new ReviewInvitationError(
            'This product is not part of the purchase.', 410
        );
    }

    const item = await Item.findByPk(
        invitationItem.item_id,
        query
    );

    if (!item) {
        throw new ReviewInvitationError(
            'Product is no longer available.', 404
        );
    }

    const existingReview = await ProductReview.findOne({
        where: order.customer_id
            ? {
                item_id: item.id,
                customer_id: order.customer_id
            }
            : {
                item_id: item.id,
                order_id: order.id
            },
        ...query
    });

    if (existingReview) {
        throw new ReviewInvitationError(
            'This product has already been reviewed.', 409
        );
    }

    return {
        invitation,
        invitationItem,
        order,
        item
    };
}

module.exports = {
    ReviewInvitationError,
    validateReviewInvitation
};
