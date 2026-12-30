'use strict';

const {
    ProductReview,
    ProductReviewImage,
    Item,
    Customer,
    Order,
    OrderItem,
} = require('../models');

const { fn, col } = require('sequelize');
const { randomInt } = require('node:crypto');
const { notifyAdmins } = require('./adminNotificationController');
const { recordAuditLog } = require('../services/auditLogService');
const path = require('node:path');
const { UPLOAD_ROOT, buildFileUrl } = require('../utils/fileStorage');

function maskName(value) {
    const name = String(value || '').trim();
    if (!name) return 'Customer';

    const chars = Array.from(name);
    if (chars.length <= 2) return chars[0] + '*'.repeat(Math.max(1, chars.length - 1));

    return chars[0] + '*'.repeat(chars.length - 2) + chars[chars.length - 1];
}

function publicReviewerName(review) {
    if (!review.customer_id) {
        if (review.display_name && review.guest_name) {
            return review.guest_name;
        }

        return `Guest #${review.guest_number}`;
    }

    const firstName = review.customer?.first_name || '';
    const lastName = review.customer?.last_name || '';

    if (review.display_name) {
        return [firstName, lastName].filter(Boolean).join(' ') || 'Customer';
    }

    return [maskName(firstName), maskName(lastName)]
        .filter(Boolean)
        .join(' ') || 'Customer';
}

function generateGuestNumber() {
    return String(randomInt(100000, 1000000));
}

// Public: approved reviews and summary for one product.
exports.getProductReviews = async (req, res) => {
    try {
        const { itemId } = req.params;

        if (!/^\d+$/.test(String(itemId))) {
            return res.status(400).json({ message: 'Invalid product ID.' });
        }

        const item = await Item.findByPk(itemId, {
            attributes: ['id'],
        });

        if (!item) {
            return res.status(404).json({ message: 'Product not found.' });
        }

        const reviews = await ProductReview.findAll({
            where: {
                item_id: itemId,
                status: 'approved',
            },
            attributes: [
                'id',
                'customer_id',
                'guest_number',
                'guest_name',
                'display_name',
                'rating',
                'review_title',
                'review_text',
                'is_verified_purchase',
                'created_at',
            ],
            include: [
                {
                    model: Customer,
                    as: 'customer',
                    attributes: ['first_name', 'last_name'],
                },
                {
                    model: ProductReviewImage,
                    as: 'images',
                    attributes: ['id', 'file_path'],
                },
            ],
            order: [['created_at', 'DESC']],
        });

        const publicReviews = reviews.map((review) => {
            const values = review.toJSON ? review.toJSON() : { ...review };
            const displayName = publicReviewerName(values);

            delete values.customer_id;
            delete values.guest_number;
            delete values.guest_name;
            delete values.display_name;
            delete values.customer;

            const images = (values.images || []).map(image => ({
                id: image.id,
                url: buildFileUrl(image.file_path),
            }));

            return {
                ...values,
                images,
                reviewer_name: displayName,
            };
        });

        const summary = await ProductReview.findOne({
            where: {
                item_id: itemId,
                status: 'approved',
            },
            attributes: [
                [fn('AVG', col('rating')), 'averageRating'],
                [fn('COUNT', col('id')), 'reviewCount'],
            ],
            raw: true,
        });

        return res.json({
            data: {
                reviews: publicReviews,
                averageRating: Number(summary?.averageRating || 0),
                reviewCount: Number(summary?.reviewCount || 0),
            },
        });
    } catch (error) {
        console.error('Get customer product reviews error:', error);
        return res.status(500).json({
            message: 'Unable to load product reviews.',
        });
    }
};

// Registered purchasers can submit ordinary reviews.
// Identity, display preference, approval and purchase verification are server-controlled.
exports.createCustomerReview = async (req, res) => {
    try {
        const customerId = req.customer?.id ?? null;

        if (!customerId) {
            return res.status(403).json({
                message: 'Please sign in or use your purchase review invitation.'
            });
        }
        const {
            item_id,
            rating,
            review_title,
            review_text,
        } = req.body || {};

        if (!/^\d+$/.test(String(item_id ?? ''))) {
            return res.status(400).json({
                message: 'A valid product is required.',
            });
        }

        if (
            !Number.isInteger(Number(rating)) ||
            Number(rating) < 1 ||
            Number(rating) > 5
        ) {
            return res.status(400).json({
                message: 'Rating must be between 1 and 5.',
            });
        }

        const title = String(review_title ?? '').trim();
        const reviewText = String(review_text ?? '').trim();

        if (title.length > 200 || reviewText.length > 5000) {
            return res.status(400).json({
                message: 'The review title or text is too long.',
            });
        }

        if (!title && !reviewText) {
            return res.status(400).json({
                message: 'Please enter a review title or review text.',
            });
        }

        const requestedDisplayName =
            req.body?.display_name === true ||
            req.body?.display_name === 'true';

        let guestName = null;

        if (!customerId && requestedDisplayName) {
            const suppliedName = req.body?.guest_name;

            if (
                suppliedName != null &&
                typeof suppliedName !== 'string'
            ) {
                return res.status(400).json({
                    message: 'Please enter a valid name.',
                });
            }

            const normalizedName = (suppliedName || '').trim();

            if (normalizedName.length > 100) {
                return res.status(400).json({
                    message: 'Your name must not exceed 100 characters.',
                });
            }

            guestName = normalizedName || null;
        }

        const item = await Item.findByPk(item_id);

        if (!item) {
            return res.status(404).json({ message: 'Product not found.' });
        }

        if (customerId) {
            const existingReview = await ProductReview.findOne({
                where: { item_id, customer_id: customerId },
                attributes: ['id'],
            });

            if (existingReview) {
                return res.status(409).json({
                    message: 'You have already reviewed this product.',
                });
            }
        }

        // Only a delivered order belonging to this signed-in customer qualifies.
        const purchasedOrderItem = customerId
            ? await OrderItem.findOne({
                where: { item_id },
                include: [{
                    model: Order,
                    as: 'order',
                    required: true,
                    where: {
                        customer_id: customerId,
                        status: 'delivered',
                        payment_status: 'paid',
                        order_type: 'online',
                    },
                    attributes: ['id'],
                }],
                order: [['id', 'DESC']],
            })
            : null;

        if (!purchasedOrderItem) {
            return res.status(403).json({
                message: 'Only customers who have purchased and received this product can submit a review.'
            });
        }

        let guestNumber = null;

        if (!customerId) {
            // Retry in the unlikely event of a six-digit collision.
            for (let attempt = 0; attempt < 10; attempt += 1) {
                const candidate = generateGuestNumber();
                const existingGuest = await ProductReview.findOne({
                    where: { guest_number: candidate },
                    attributes: ['id'],
                });

                if (!existingGuest) {
                    guestNumber = candidate;
                    break;
                }
            }

            if (!guestNumber) {
                return res.status(503).json({
                    message: 'Unable to generate a guest review ID. Please try again.',
                });
            }
        }

        const displayName = customerId
            ? requestedDisplayName
            : Boolean(guestName);

        const reviewData = {
            item_id,
            customer_id: customerId,
            guest_number: guestNumber,
            guest_name: guestName,
            display_name: displayName,
            order_id: purchasedOrderItem?.order_id ?? null,
            rating: Number(rating),
            review_title: title || null,
            review_text: reviewText || null,
            status: 'pending',
            is_verified_purchase: Boolean(purchasedOrderItem),
        };

        let review = null;

        for (let attempt = 0; attempt < (customerId ? 1 : 10); attempt += 1) {
            try {
                review = await ProductReview.create(reviewData);
                await recordAuditLog({
                    userId: null,
                    action: 'CUSTOMER_PRODUCT_REVIEW_SUBMITTED',
                    module: 'PRODUCT_REVIEW',
                    entityType: 'ProductReview',
                    entityId: String(review.id),
                    description: 'Customer submitted a product review for moderation',
                    newValues: {
                        review_id: review.id,
                        item_id: review.item_id,
                        order_id: review.order_id,
                        rating: review.rating,
                        status: review.status,
                        is_verified_purchase: review.is_verified_purchase,
                        is_guest: !review.customer_id
                    },
                    ipAddress: req.ip || null,
                    userAgent: req.get('user-agent') || null,
                    requestId: req.id || req.requestId || null
                });
                await notifyAdmins({ type: 'review', title: 'New product review', message: `A customer submitted a review for product ${review.item_id}.`, referenceType: 'product_review', referenceId: review.id });
                break;
            } catch (error) {
                if (
                    !customerId &&
                    error.name === 'SequelizeUniqueConstraintError' &&
                    attempt < 9 &&
                    error.fields &&
                    (error.fields.guest_number || error.errors?.some(
                        (entry) => entry.path === 'guest_number'
                    ))
                ) {
                    guestNumber = generateGuestNumber();
                    reviewData.guest_number = guestNumber;
                    continue;
                }

                throw error;
            }
        }

        if (!review) {
            return res.status(503).json({
                message: 'Unable to generate a guest review ID. Please try again.',
            });
        }

        const uploadedImages = req.files || [];

        if (uploadedImages.length) {
            try {
                await ProductReviewImage.bulkCreate(
                    uploadedImages.map(file => ({
                        product_review_id: review.id,
                        file_path: file.relativePath,
                    }))
                );
            } catch (imageError) {
                await review.destroy().catch(cleanupError => {
                    console.error(
                        'Failed to roll back review after image persistence error:',
                        cleanupError.message
                    );
                });

                throw imageError;
            }
        }

        return res.status(201).json({
            message: 'Review submitted and awaiting approval.',
            data: {
                id: review.id,
                item_id: review.item_id,
                rating: review.rating,
                review_title: review.review_title,
                review_text: review.review_text,
                status: review.status,
                is_verified_purchase: review.is_verified_purchase,
                created_at: review.created_at,
                reviewer_name: customerId
                    ? undefined
                    : (guestName || `Guest #${guestNumber}`),
            },
        });
    } catch (error) {
        if (error.name === 'SequelizeUniqueConstraintError') {
            return res.status(409).json({
                message: 'You have already reviewed this product.',
            });
        }

        console.error('Create customer review error:', error);
        return res.status(500).json({
            message: 'Unable to submit your review.',
        });
    }
};

// Current uploads are relative to UPLOAD_ROOT. Convert legacy absolute
// filenames inside that directory before passing them to the public URL helper.
function accountReviewImages(images) {
    return (images || []).flatMap(({ id, file_path: stored }) => {
        if (!stored) return [];
        if (/^https?:\/\//i.test(stored)) return [{ id, url: buildFileUrl(stored) }];

        const relative = stored.startsWith(UPLOAD_ROOT + path.sep)
            ? path.relative(UPLOAD_ROOT, stored)
            : stored.replace(/^\/?uploads\//, '');
        if (path.isAbsolute(relative) || relative.includes('\\') ||
            relative.split('/').includes('..') || !relative) return [];

        return [{ id, url: buildFileUrl(relative) }];
    });
}

// Authenticated customer: see only their own reviews.
exports.getMyReviews = async (req, res) => {
    try {
        const reviews = await ProductReview.findAll({
            where: {
                customer_id: req.customer.id,
            },
            include: [{
                model: Item,
                as: 'item',
            }, {
                association: ProductReview.associations.images,
                attributes: ['id', 'file_path'],
                required: false,
            }],
            order: [['created_at', 'DESC']],
        });

        const data = reviews.map(review => {
            const values = review.toJSON();
            return { ...values, images: accountReviewImages(values.images) };
        });
        return res.json({ data });
    } catch (error) {
        console.error('Get my reviews error:', error);
        return res.status(500).json({
            message: 'Unable to load your reviews.',
        });
    }
};

// Validate a review invitation without consuming its token.
exports.validateInvitation = async (req, res) => {
    res.set('Cache-Control', 'no-store');

    const {
        validateReviewInvitation,
        ReviewInvitationError
    } = require(
        '../services/reviewInvitationValidationService'
    );

    try {
        const { item, order } = await validateReviewInvitation(
            req.body?.token
        );

        return res.json({
            data: {
                item_id: String(item.id),
                item_name: item.item_name,
                is_guest_purchase: !order.customer_id,
                is_verified_purchase: true
            }
        });
    } catch (error) {
        if (error instanceof ReviewInvitationError) {
            return res.status(error.status).json({
                message: error.message
            });
        }

        console.error(
            'Review invitation validation failed'
        );

        return res.status(500).json({
            message: 'Unable to validate review invitation.'
        });
    }
};

// Submit a verified review using a secure purchase invitation.
exports.submitInvitationReview = async (req, res) => {
    res.set('Cache-Control', 'no-store');

    const {
        submitInvitationReview
    } = require(
        '../services/reviewInvitationSubmissionService'
    );

    const {
        ReviewInvitationError
    } = require(
        '../services/reviewInvitationValidationService'
    );

    try {
        const review = await submitInvitationReview({
            token: req.body?.token,
            body: req.body,
            files: req.files || [],
            authenticatedCustomerId:
                req.customer?.id ?? null
        });

        try {
            await recordAuditLog({
                userId: null,
                action: 'CUSTOMER_PRODUCT_REVIEW_SUBMITTED',
                module: 'PRODUCT_REVIEW',
                entityType: 'ProductReview',
                entityId: String(review.id),
                description:
                    'Verified review submitted using purchase invitation',
                newValues: {
                    review_id: review.id,
                    item_id: review.item_id,
                    order_id: review.order_id,
                    rating: review.rating,
                    status: review.status,
                    is_verified_purchase: true,
                    is_guest: !review.customer_id
                },
                ipAddress: req.ip || null,
                userAgent: req.get('user-agent') || null,
                requestId: req.id || req.requestId || null
            });

            await notifyAdmins({
                type: 'review',
                title: 'New verified product review',
                message:
                    `A customer submitted a verified review for product ${review.item_id}.`,
                referenceType: 'product_review',
                referenceId: review.id
            });
        } catch {
            console.error(
                'Post-submission review notification failed'
            );
        }

        return res.status(201).json({
            message:
                'Review submitted and awaiting approval.',
            data: {
                id: review.id,
                item_id: review.item_id,
                rating: review.rating,
                status: review.status,
                is_verified_purchase: true
            }
        });
    } catch (error) {
        if (error instanceof ReviewInvitationError) {
            return res.status(error.status).json({
                message: error.message
            });
        }

        if (
            error.name ===
                'SequelizeUniqueConstraintError'
        ) {
            return res.status(409).json({
                message:
                    'You have already reviewed this product.'
            });
        }

        console.error(
            'Invitation review submission failed'
        );

        return res.status(500).json({
            message: 'Unable to submit your review.'
        });
    }
};


// Determine whether a signed-in customer can review a product.
exports.getReviewEligibility = async (req, res) => {
    res.set('Cache-Control', 'no-store');

    try {
        const itemId = req.params.itemId;
        const customerId = req.customer?.id ?? null;

        if (!/^[1-9][0-9]*$/.test(String(itemId))) {
            return res.status(400).json({
                message: 'Invalid product ID.'
            });
        }

        if (!customerId) {
            return res.json({
                data: {
                    eligible: false,
                    reason: 'authentication_required'
                }
            });
        }

        const existingReview = await ProductReview.findOne({
            where: {
                item_id: itemId,
                customer_id: customerId
            },
            attributes: ['id']
        });

        if (existingReview) {
            return res.json({
                data: {
                    eligible: false,
                    reason: 'already_reviewed'
                }
            });
        }

        const purchasedItem = await OrderItem.findOne({
            where: {
                item_id: itemId
            },
            include: [{
                model: Order,
                as: 'order',
                required: true,
                where: {
                    customer_id: customerId,
                    status: 'delivered',
                    payment_status: 'paid',
                    order_type: 'online'
                },
                attributes: ['id']
            }],
            attributes: ['id']
        });

        return res.json({
            data: {
                eligible: Boolean(purchasedItem),
                reason: purchasedItem
                    ? 'verified_purchase'
                    : 'purchase_required'
            }
        });
    } catch {
        console.error('Review eligibility check failed');

        return res.status(500).json({
            message: 'Unable to check review eligibility.'
        });
    }
};
