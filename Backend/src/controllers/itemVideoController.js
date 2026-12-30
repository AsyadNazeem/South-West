'use strict';

const { ItemVideo, Item, sequelize } = require('../models');
const { removeStoredFile } = require('../utils/fileStorage');
const {
    isVideoR2Enabled,
    uploadVideo,
    deleteVideo
} = require('../services/videoR2StorageService');
const { HttpError, toBool } = require('../utils/requestHelpers');
const { recordAuditLog } = require('../services/auditLogService');

const itemInclude = [
    {
        model: Item,
        as: 'item',
        attributes: ['id', 'item_code', 'item_name']
    }
];

const rollbackQuietly = async (transaction) => {
    if (!transaction.finished) {
        await transaction.rollback();
    }
};

const sendError = (res, error, label, fallbackMessage) => {
    if (error instanceof HttpError) {
        return res.status(error.status).json({ message: error.message });
    }

    console.error(`${label}:`, error);

    return res.status(500).json({ message: fallbackMessage });
};


// GET /api/item-videos  (optional ?item_id=)
const getItemVideos = async (req, res) => {
    try {
        const where = {};

        if (req.query.item_id) {
            where.item_id = req.query.item_id;
        }

        const videos = await ItemVideo.findAll({
            where,
            include: itemInclude,
            order: [['item_id', 'ASC']]
        });

        return res.status(200).json({
            message: 'Item videos retrieved successfully',
            data: videos
        });
    } catch (error) {
        return sendError(
            res, error,
            'Get item videos error',
            'Failed to retrieve item videos'
        );
    }
};


// GET /api/item-videos/:id
const getItemVideoById = async (req, res) => {
    try {
        const video = await ItemVideo.findByPk(req.params.id, {
            include: itemInclude
        });

        if (!video) {
            return res.status(404).json({
                message: 'Item video not found'
            });
        }

        return res.status(200).json({
            message: 'Item video retrieved successfully',
            data: video
        });
    } catch (error) {
        return sendError(
            res, error,
            'Get item video error',
            'Failed to retrieve item video'
        );
    }
};


// POST /api/item-videos   (multipart: video, item_id, is_active)
const createItemVideo = async (req, res) => {
    const file = req.file;

    if (!file) {
        return res.status(400).json({
            message: 'Video file is required'
        });
    }

    const transaction = await sequelize.transaction();
    let uploadedR2Key = null;
    const storageDriver = isVideoR2Enabled() ? 'r2' : 'local';

    try {
        const { item_id, is_active } = req.body;

        if (!item_id) {
            throw new HttpError(400, 'Item ID is required');
        }

        const item = await Item.findByPk(item_id, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });

        if (!item) {
            throw new HttpError(404, 'Item not found');
        }

        const existing = await ItemVideo.findOne({
            where: { item_id },
            transaction
        });

        if (existing) {
            throw new HttpError(
                409,
                'This item already has a video. Delete it before uploading a new one'
            );
        }

        let storedFilePath = file.relativePath;

        if (storageDriver === 'r2') {
            if (!file.path) {
                throw new Error('Temporary video upload path is unavailable');
            }

            const uploaded = await uploadVideo(
                file.relativePath,
                file.path,
                file.mimetype
            );
            uploadedR2Key = uploaded.key;
            storedFilePath = uploaded.key;
        }

        const video = await ItemVideo.create(
            {
                item_id,
                file_name: file.filename,
                file_path: storedFilePath,
                storage_driver: storageDriver,
                mime_type: file.mimetype,
                file_size: file.size,
                is_active: toBool(is_active, true)
            },
            { transaction }
        );

        await recordAuditLog({
            userId: req.user.id,
            action: 'ITEM_VIDEO_CREATED',
            module: 'items',
            entityType: 'item_video',
            entityId: video.id,
            description: `Video created for item ID ${item_id}`,
            newValues: {
                item_id: video.item_id,
                file_name: video.file_name,
                mime_type: video.mime_type,
                file_size: video.file_size,
                storage_driver: video.storage_driver,
                is_active: video.is_active
            },
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            requestId: req.id || null,
            transaction
        });

        await transaction.commit();

        if (storageDriver === 'r2') {
            try {
                const cleanup = await removeStoredFile(file.relativePath);
                if (cleanup.status === 'failed' || cleanup.status === 'invalid_path') {
                    console.error('Temporary video file cleanup requires follow-up.');
                }
            } catch (cleanupError) {
                console.error('Temporary video file cleanup requires follow-up.');
            }
        }

        return res.status(201).json({
            message: 'Item video created successfully',
            data: video
        });
    } catch (error) {
        await rollbackQuietly(transaction);

        if (uploadedR2Key) {
            try {
                await deleteVideo(uploadedR2Key);
            } catch (cleanupError) {
                console.error('R2 video upload cleanup requires follow-up.');
            }
        }

        try {
            const cleanup = await removeStoredFile(file.relativePath);

            if (cleanup.status === 'failed' || cleanup.status === 'invalid_path') {
                console.error('Temporary video upload cleanup requires follow-up.');
            }
        } catch (cleanupError) {
            console.error('Temporary video upload cleanup requires follow-up.');
        }

        // Unique key on item_id (race between two uploads)
        if (error.name === 'SequelizeUniqueConstraintError') {
            return res.status(409).json({
                message: 'This item already has a video'
            });
        }

        return sendError(
            res, error,
            'Create item video error',
            'Failed to create item video'
        );
    }
};


// PUT /api/item-videos/:id   (JSON: is_active)

const updateItemVideo = async (req, res) => {
    const transaction = await sequelize.transaction();

    try {
        const video = await ItemVideo.findByPk(req.params.id, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });

        if (!video) {
            throw new HttpError(404, 'Item video not found');
        }

        const oldValues = {
            is_active: video.is_active
        };

        if (req.body.is_active !== undefined) {
            await video.update({
                is_active: toBool(req.body.is_active, video.is_active)
            }, { transaction });
        }

        await recordAuditLog({
            userId: req.user.id,
            action: 'ITEM_VIDEO_UPDATED',
            module: 'items',
            entityType: 'item_video',
            entityId: video.id,
            description: `Video updated for item ID ${video.item_id}`,
            oldValues,
            newValues: {
                is_active: video.is_active
            },
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            requestId: req.id || null,
            transaction
        });

        await transaction.commit();

        return res.status(200).json({
            message: 'Item video updated successfully',
            data: video
        });
    } catch (error) {
        await rollbackQuietly(transaction);

        return sendError(
            res,
            error,
            'Update item video error',
            'Failed to update item video'
        );
    }
};



// DELETE /api/item-videos/:id

const deleteItemVideo = async (req, res) => {
    const transaction = await sequelize.transaction();

    try {
        const video = await ItemVideo.findByPk(req.params.id, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });

        if (!video) {
            throw new HttpError(404, 'Item video not found');
        }

        const filePath = video.file_path;
        const storageDriver = video.storage_driver || 'local';

        const oldValues = {
            item_id: video.item_id,
            file_name: video.file_name,
            mime_type: video.mime_type,
            file_size: video.file_size,
            storage_driver: storageDriver,
            is_active: video.is_active
        };

        await video.destroy({ transaction });

        await recordAuditLog({
            userId: req.user.id,
            action: 'ITEM_VIDEO_DELETED',
            module: 'items',
            entityType: 'item_video',
            entityId: video.id,
            description: `Video deleted from item ID ${video.item_id}`,
            oldValues,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            requestId: req.id || null,
            transaction
        });

        await transaction.commit();

        try {
            const cleanup = storageDriver === 'r2'
                ? await deleteVideo(filePath)
                : await removeStoredFile(filePath);

            if (cleanup.status === 'failed' || cleanup.status === 'invalid_path') {
                console.error(`Video file cleanup requires follow-up for video ID ${video.id}`);
            }
        } catch (cleanupError) {
            console.error(`Video file cleanup requires follow-up for video ID ${video.id}`);
        }

        return res.status(200).json({
            message: 'Item video deleted successfully'
        });
    } catch (error) {
        await rollbackQuietly(transaction);

        return sendError(
            res,
            error,
            'Delete item video error',
            'Failed to delete item video'
        );
    }
};



module.exports = {
    getItemVideos,
    getItemVideoById,
    createItemVideo,
    updateItemVideo,
    deleteItemVideo
};
