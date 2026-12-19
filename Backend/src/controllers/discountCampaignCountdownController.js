'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { Op } = require('sequelize');
const { recordAuditLog } = require('../services/auditLogService');

async function auditCountdown(req, action) {
    try {
        await recordAuditLog({
            userId: req.user?.id ??
                req.user?.user_id ??
                req.user?.userId ??
                null,
            action,
            module: 'DISCOUNT_CAMPAIGN',
            entityType: 'DiscountCampaign',
            entityId: String(req.params.id),
            description: 'Updated campaign countdown configuration',
            ipAddress: req.ip ?? null,
            userAgent: req.get('user-agent') ?? null,
            requestId: req.id ?? req.requestId ?? null
        });
    } catch (error) {
        console.error(
            'Countdown audit logging failed:',
            error.message
        );
    }
}

const {
    sequelize,
    DiscountCampaign
} = require('../models');

const {
    UPLOAD_ROOT,
    buildFileUrl,
    removeStoredFile
} = require('../utils/fileStorage');

const {
    getCountdown
} = require('../utils/discountCampaignSchedule');

const WIDTH = 1600;
const HEIGHT = 533;

function requestError(status, message) {
    return Object.assign(
        new Error(message),
        { status }
    );
}

function validId(id) {
    return /^[1-9]\d*$/.test(String(id));
}

function handleError(res, error) {
    if (error.status) {
        return res.status(error.status).json({
            message: error.message
        });
    }

    if (
        error.name === 'SequelizeUniqueConstraintError' ||
        error.original?.code === 'ER_LOCK_DEADLOCK'
    ) {
        return res.status(409).json({
            message: 'Another administrator updated the countdown. Please retry.'
        });
    }

    console.error('Campaign countdown error:', error);

    return res.status(500).json({
        message: 'Unable to process campaign countdown.'
    });
}

function presentCountdown(campaign, now = new Date()) {
    if (!campaign) return null;

    const countdown = getCountdown(campaign, now);

    if (!countdown) return null;

    return {
        id: String(campaign.id),
        campaign_name: campaign.campaign_name,
        background_url: campaign.countdown_background_url
            ? buildFileUrl(campaign.countdown_background_url)
            : null,
        overlay_opacity: Number(
            campaign.countdown_overlay_opacity
        ),
        start_date: campaign.start_date,
        end_date: campaign.end_date,
        ...countdown
    };
}

exports.getFeaturedCountdown = async (req, res) => {
    res.set('Cache-Control', 'no-store');

    try {
        const campaign = await DiscountCampaign.findOne({
            where: {
                countdown_featured_slot: 1
            },
            attributes: [
                'id',
                'campaign_name',
                'status',
                'start_date',
                'end_date',
                'countdown_background_url',
                'countdown_overlay_opacity'
            ]
        });

        const now = new Date();

        return res.json({
            server_time: now.toISOString(),
            data: presentCountdown(campaign, now)
        });
    } catch (error) {
        return handleError(res, error);
    }
};

exports.updateCountdownSettings = async (req, res) => {
    try {
        if (!validId(req.params.id)) {
            throw requestError(400, 'Invalid campaign ID.');
        }

        const {
            overlay_opacity,
            featured,
            remove_background = false
        } = req.body;

        if (typeof remove_background !== 'boolean') {
            throw requestError(400, 'Invalid background option.');
        }

        if (
            !Number.isInteger(overlay_opacity) ||
            overlay_opacity < 30 ||
            overlay_opacity > 80
        ) {
            throw requestError(
                400,
                'Overlay opacity must be between 30 and 80.'
            );
        }

        if (typeof featured !== 'boolean') {
            throw requestError(
                400,
                'Featured must be a boolean.'
            );
        }

        let removedBackground = null;

        const campaign = await sequelize.transaction(
            async transaction => {
                const selected = await DiscountCampaign.findByPk(
                    req.params.id,
                    {
                        transaction,
                        lock: transaction.LOCK.UPDATE
                    }
                );

                if (!selected) {
                    throw requestError(
                        404,
                        'Campaign not found.'
                    );
                }

                if (featured) {
                    if (!getCountdown(selected)) {
                        throw requestError(
                            400,
                            'Select an upcoming or running campaign.'
                        );
                    }

                    await DiscountCampaign.update(
                        { countdown_featured_slot: null },
                        {
                            where: {
                                countdown_featured_slot: 1,
                                id: { [Op.ne]: selected.id }
                            },
                            transaction
                        }
                    );
                }

                if (remove_background) {
                    removedBackground =
                        selected.countdown_background_url;
                }

                await selected.update({
                    ...(remove_background
                        ? { countdown_background_url: null }
                        : {}),
                    countdown_overlay_opacity: overlay_opacity,
                    countdown_featured_slot: featured ? 1 : null
                }, { transaction });

                return selected;
            }
        );

        if (
            removedBackground &&
            /^campaign-countdowns\/[a-f0-9-]+\.webp$/i
                .test(removedBackground)
        ) {
            await removeStoredFile(removedBackground);
        }

        await auditCountdown(
            req,
            'DISCOUNT_CAMPAIGN_COUNTDOWN_UPDATED'
        );

        return res.json({
            message: 'Countdown settings saved.',
            data: {
                id: String(campaign.id),
                countdown_overlay_opacity:
                    campaign.countdown_overlay_opacity,
                countdown_featured_slot:
                    campaign.countdown_featured_slot
            }
        });
    } catch (error) {
        return handleError(res, error);
    }
};

exports.uploadCountdownBackground = async (req, res) => {
    let newPath = null;
    let committed = false;

    try {
        if (!validId(req.params.id)) {
            throw requestError(400, 'Invalid campaign ID.');
        }

        if (!req.file?.buffer) {
            throw requestError(
                400,
                'A background image is required.'
            );
        }

        let image;

        try {
            image = sharp(req.file.buffer, {
                limitInputPixels: 20000000
            });

            const metadata = await image.metadata();

            if (
                !['jpeg', 'png', 'webp'].includes(
                    metadata.format
                ) ||
                (metadata.pages || 1) !== 1 ||
                metadata.width !== WIDTH ||
                metadata.height !== HEIGHT
            ) {
                throw new Error('Invalid image');
            }
        } catch {
            throw requestError(
                400,
                'Upload a cropped 1600 × 533 JPG, PNG or WebP image.'
            );
        }

        const directory = path.join(
            UPLOAD_ROOT,
            'campaign-countdowns'
        );

        await fs.promises.mkdir(directory, {
            recursive: true
        });

        const filename = `${crypto.randomUUID()}.webp`;

        newPath = `campaign-countdowns/${filename}`;

        await image
            .webp({ quality: 85 })
            .toFile(path.join(directory, filename));

        const oldPath = await sequelize.transaction(
            async transaction => {
                const campaign = await DiscountCampaign.findByPk(
                    req.params.id,
                    {
                        transaction,
                        lock: transaction.LOCK.UPDATE
                    }
                );

                if (!campaign) {
                    throw requestError(
                        404,
                        'Campaign not found.'
                    );
                }

                const previous =
                    campaign.countdown_background_url;

                await campaign.update({
                    countdown_background_url: newPath
                }, { transaction });

                return previous;
            }
        );

        committed = true;

        if (
            oldPath &&
            /^campaign-countdowns\/[a-f0-9-]+\.webp$/i.test(oldPath)
        ) {
            await removeStoredFile(oldPath);
        }

        await auditCountdown(
            req,
            'DISCOUNT_CAMPAIGN_COUNTDOWN_IMAGE_UPLOADED'
        );

        return res.json({
            message: 'Countdown background uploaded.',
            data: {
                countdown_background_url: newPath,
                background_url: buildFileUrl(newPath)
            }
        });
    } catch (error) {
        return handleError(res, error);
    } finally {
        if (newPath && !committed) {
            await removeStoredFile(newPath);
        }
    }
};

exports.presentCountdown = presentCountdown;
