'use strict';

const {
    Order,
    OrderItem,
    Customer,
    Item,
    ProductReview,
    ReviewInvitationItem
} = require('../models');

const {
    generateReviewToken,
    hashReviewToken,
    getTokenExpiry
} = require('./reviewTokenService');

const {
    generateOptOutToken,
    isReviewEmailOptedOut,
    normalizeEmail
} = require('./reviewEmailOptOutService');

const {
    getOrderEmailImages
} = require('./orderEmailImageService');

function getReviewOrigin(key, fallback) {
    const value = new URL(process.env[key] || fallback);

    if (
        value.protocol !== 'https:' ||
        value.username ||
        value.password ||
        value.pathname !== '/' ||
        value.search ||
        value.hash
    ) {
        throw new Error('Invalid review email origin configuration');
    }

    return value.origin;
}

function buildProductReviewUrl(item, token) {
    const slug = String(item.slug || '').trim();
    const publicId = String(item.public_id || '').trim();

    if (
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(slug) ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(publicId)
    ) {
        throw new Error('Invalid product URL identity');
    }

    return (
        `${getReviewOrigin(
            'REVIEW_EMAIL_STOREFRONT_URL',
            'https://southwest.lk'
        )}/product/${slug}-${publicId}` +
        `#review-token=${token}`
    );
}

async function prepareReviewEmail(invitation, transaction) {
    if (!transaction) {
        throw new Error('Review preparation requires a transaction');
    }

    const query = {
        transaction,
        logging: false
    };

    const order = await Order.findByPk(
        invitation.order_id,
        {
            ...query,
            lock: transaction.LOCK.UPDATE
        }
    );

    if (
        !order ||
        order.order_type !== 'online' ||
        order.status !== 'delivered' ||
        order.payment_status !== 'paid'
    ) {
        return {
            skip: true,
            reason: 'order_not_eligible'
        };
    }

    if (invitation.opted_out_at) {
        return {
            skip: true,
            reason: 'recipient_opted_out'
        };
    }

    const customer = order.customer_id
        ? await Customer.findByPk(
            order.customer_id,
            query
        )
        : null;

    const rawEmail = order.customer_email ||
        customer?.email;

    if (!rawEmail) {
        return {
            skip: true,
            reason: 'missing_email'
        };
    }

    let email;

    try {
        email = normalizeEmail(rawEmail);
    } catch {
        return {
            skip: true,
            reason: 'invalid_email'
        };
    }

    if (
        await isReviewEmailOptedOut(email, {
            transaction
        })
    ) {
        return {
            skip: true,
            reason: 'recipient_opted_out'
        };
    }

    const invitationItems =
        await ReviewInvitationItem.findAll({
            where: {
                invitation_id: invitation.id
            },
            order: [['id', 'ASC']],
            ...query,
            lock: transaction.LOCK.UPDATE
        });

    const products = [];

    for (const row of invitationItems) {
        if (row.reviewed_at || row.review_id) {
            continue;
        }

        const purchasedItem = await OrderItem.findOne({
            where: {
                order_id: order.id,
                item_id: row.item_id
            },
            ...query
        });

        if (!purchasedItem) continue;

        const item = await Item.findByPk(
            row.item_id,
            query
        );

        if (!item || !item.is_active) continue;

        const existingReview =
            await ProductReview.findOne({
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

        if (existingReview) continue;

        const token = generateReviewToken(
            invitation.id,
            row.id
        );

        const tokenHash = hashReviewToken(token);

        if (row.token_hash) {
            if (row.token_hash !== tokenHash) {
                throw new Error(
                    'Review token configuration changed'
                );
            }

            if (
                !row.expires_at ||
                new Date(row.expires_at).getTime()
                    <= Date.now()
            ) {
                continue;
            }
        } else {
            await row.update({
                token_hash: tokenHash,
                expires_at: getTokenExpiry()
            }, query);
        }

        products.push({
            itemId: String(item.id),
            name: item.item_name,
            reviewUrl: buildProductReviewUrl(
                item,
                token
            )
        });
    }

    if (!products.length) {
        return {
            skip: true,
            reason: 'no_eligible_products'
        };
    }

    const customerName = [
        customer?.first_name,
        customer?.last_name
    ].filter(Boolean).join(' ');

    const unsubscribeToken =
        generateOptOutToken(email);

    return {
        skip: false,
        to: email,
        customerName,
        orderNumber: order.order_number,
        invitationId: String(invitation.id),
        products,
        unsubscribeUrl:
            getReviewOrigin(
                'REVIEW_EMAIL_API_URL',
                'https://api.southwest.lk'
            ) +
            '/api/review-email/unsubscribe?token=' +
            unsubscribeToken
    };
}

async function attachReviewEmailImages(details) {
    if (details.skip) return details;

    const images = await getOrderEmailImages(
        details.products.map(product => product.itemId)
    );

    return {
        ...details,
        products: details.products.map(product => ({
            ...product,
            imageUrl: images.get(product.itemId) || null
        }))
    };
}

module.exports = {
    buildProductReviewUrl,
    prepareReviewEmail,
    attachReviewEmailImages
};
