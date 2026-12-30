'use strict';

const express = require('express');
const router = express.Router();

const controller = require(
    '../controllers/reviewEmailOptOutController'
);

const {
    customerReviewSubmitLimiter
} = require('../middleware/customerReviewRateLimit');

router.get(
    '/unsubscribe',
    customerReviewSubmitLimiter,
    controller.showConfirmation
);

router.post(
    '/unsubscribe',
    customerReviewSubmitLimiter,
    express.urlencoded({
        extended: false,
        limit: '2kb',
        parameterLimit: 2
    }),
    controller.confirmUnsubscribe
);

module.exports = router;
