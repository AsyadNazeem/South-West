
'use strict';

const express = require('express');
const multer = require('multer');

const countdownController = require(
    '../controllers/discountCampaignCountdownController'
);

const countdownUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 0,
        parts: 2
    }
}).single('image');

function uploadCountdownImage(req, res, next) {
    countdownUpload(req, res, error => {
        if (!error) return next();

        return res.status(
            error.code === 'LIMIT_FILE_SIZE' ? 413 : 400
        ).json({
            message: error.code === 'LIMIT_FILE_SIZE'
                ? 'Countdown image must not exceed 5 MB.'
                : 'Upload one valid countdown background image.'
        });
    });
}
const router = express.Router();

const controller = require('../controllers/discountCampaignController');
const authMiddleware = require('../middleware/authMiddleware');
const { requirePermission } = require('../middleware/requirePermission');
const { uploadCampaignFrame } = require('../middleware/uploadMiddleware');

router.get(
    '/',
    authMiddleware,
    requirePermission('discount_campaigns.view'),
    controller.getAllCampaigns
);

router.get(
    '/:id',
    authMiddleware,
    requirePermission('discount_campaigns.view'),
    controller.getCampaignById
);

router.post(
    '/',
    authMiddleware,
    requirePermission('discount_campaigns.create'),
    controller.createCampaign
);

router.put(
    '/:id',
    authMiddleware,
    requirePermission('discount_campaigns.update'),
    controller.updateCampaign
);

router.post(
    '/:id/visual-frame',
    authMiddleware,
    requirePermission('discount_campaigns.update'),
    uploadCampaignFrame,
    controller.uploadCampaignVisualFrame
);

router.patch(
    '/:id/status',
    authMiddleware,
    requirePermission('discount_campaigns.update'),
    controller.updateCampaignStatus
);

router.delete(
    '/:id',
    authMiddleware,
    requirePermission('discount_campaigns.delete'),
    controller.deleteCampaign
);

router.patch(
    '/:id/countdown',
    authMiddleware,
    requirePermission('discount_campaigns.update'),
    countdownController.updateCountdownSettings
);

router.post(
    '/:id/countdown/background',
    authMiddleware,
    requirePermission('discount_campaigns.update'),
    uploadCountdownImage,
    countdownController.uploadCountdownBackground
);

module.exports = router;
