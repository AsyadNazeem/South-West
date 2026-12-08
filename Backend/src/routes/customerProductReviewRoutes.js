'use strict';

const express = require('express');
const router = express.Router();

const customerAuth = require('../middleware/customerAuthMiddleware');
const optionalCustomerAuth = require('../middleware/optionalCustomerAuthMiddleware');
const { customerReviewSubmitLimiter } = require('../middleware/customerReviewRateLimit');
const { uploadReviewImages } = require('../middleware/uploadMiddleware');
const controller = require('../controllers/customerProductReviewController');

// Public product review list and rating summary.
router.get('/products/:itemId', controller.getProductReviews);

// Signed-in customer's own reviews.
router.get('/my', customerAuth, controller.getMyReviews);

// Only registered purchasers can submit ordinary reviews.
router.post('/', customerReviewSubmitLimiter, customerAuth, uploadReviewImages, controller.createCustomerReview);

// Validate a secure product review invitation.
router.post(
    '/invitation/validate',
    customerReviewSubmitLimiter,
    controller.validateInvitation
);

router.post(
    '/invitation/submit',
    customerReviewSubmitLimiter,
    optionalCustomerAuth,
    uploadReviewImages,
    controller.submitInvitationReview
);

// Product review eligibility for the current visitor.
router.get(
    '/products/:itemId/eligibility',
    optionalCustomerAuth,
    controller.getReviewEligibility
);

module.exports = router;
