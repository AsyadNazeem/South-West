'use strict';

const { randomInt } = require('node:crypto');

const {
    sequelize,
    ProductReview,
    ProductReviewImage
} = require('../models');

const {
    validateReviewInvitation,
    ReviewInvitationError
} = require('./reviewInvitationValidationService');

async function submitInvitationReview({
    token,
    body = {},
    files = [],
    authenticatedCustomerId = null
}) {
    const rating = Number(body.rating);

    const title = String(
        body.review_title ?? ''
    ).trim();

    const text = String(
        body.review_text ?? ''
    ).trim();

    if (
        !Number.isInteger(rating) ||
        rating < 1 ||
        rating > 5
    ) {
        throw new ReviewInvitationError(
            'Rating must be between 1 and 5.'
        );
    }

    if (
        title.length > 200 ||
        text.length > 5000
    ) {
        throw new ReviewInvitationError(
            'The review title or text is too long.'
        );
    }

    if (!title && !text) {
        throw new ReviewInvitationError(
            'Please enter a review title or review text.'
        );
    }

    const displayName =
        body.display_name === true ||
        body.display_name === 'true';

    return sequelize.transaction(async transaction => {
        const {
            invitationItem,
            order,
            item
        } = await validateReviewInvitation(token, {
            transaction
        });

        const customerId = order.customer_id ?? null;

        if (
            authenticatedCustomerId != null &&
            customerId != null &&
            String(authenticatedCustomerId) !==
                String(customerId)
        ) {
            throw new ReviewInvitationError(
                'This invitation belongs to another customer.',
                403
            );
        }

        if (
            body.item_id != null &&
            String(body.item_id) !== String(item.id)
        ) {
            throw new ReviewInvitationError(
                'Invalid product for this invitation.'
            );
        }

        let guestName = null;

        if (!customerId && displayName) {
            if (
                body.guest_name != null &&
                typeof body.guest_name !== 'string'
            ) {
                throw new ReviewInvitationError(
                    'Please enter a valid name.'
                );
            }

            guestName = (
                body.guest_name || ''
            ).trim() || null;

            if (guestName && guestName.length > 100) {
                throw new ReviewInvitationError(
                    'Your name must not exceed 100 characters.'
                );
            }
        }

        let review = null;

        for (
            let attempt = 0;
            attempt < (customerId ? 1 : 10);
            attempt++
        ) {
            try {
                review = await ProductReview.create({
                    item_id: item.id,
                    customer_id: customerId,
                    order_id: order.id,
                    guest_number: customerId
                        ? null
                        : String(randomInt(100000, 1000000)),
                    guest_name: guestName,
                    display_name: customerId
                        ? displayName
                        : Boolean(guestName),
                    rating,
                    review_title: title || null,
                    review_text: text || null,
                    status: 'pending',
                    is_verified_purchase: true
                }, { transaction });

                break;
            } catch (error) {
                const guestCollision =
                    !customerId &&
                    error.name ===
                        'SequelizeUniqueConstraintError' &&
                    (
                        error.fields?.guest_number ||
                        error.errors?.some(
                            entry =>
                                entry.path === 'guest_number'
                        )
                    );

                if (!guestCollision || attempt === 9) {
                    throw error;
                }
            }
        }

        if (!review) {
            throw new ReviewInvitationError(
                'Unable to create review. Please try again.',
                503
            );
        }

        if (files.length) {
            await ProductReviewImage.bulkCreate(
                files.map(file => ({
                    product_review_id: review.id,
                    file_path: file.relativePath
                })),
                { transaction }
            );
        }

        await invitationItem.update({
            review_id: review.id,
            reviewed_at: new Date()
        }, { transaction });

        return review;
    });
}

module.exports = {
    submitInvitationReview
};
