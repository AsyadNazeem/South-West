'use strict';

const { OrderPromotion, Order, Promotion } = require('../models');
const { recordAuditLog } = require('../services/auditLogService');

const AUDIT_MODULE = 'ORDER_PROMOTION';

const getActorId = (req) =>
    req.user?.id ?? req.user?.user_id ?? null;

const getOrderPromotionSnapshot = (record) => {
    if (!record) return null;

    return {
        id: record.id,
        order_id: record.order_id,
        promotion_id: record.promotion_id,
        promotion_code: record.promotion_code,
        discount_amount: record.discount_amount
    };
};

const auditOrderPromotion = async (
    req,
    {
        action,
        entityId = null,
        description = null,
        oldValues = null,
        newValues = null
    }
) => {
    try {
        await recordAuditLog({
            userId: getActorId(req),
            action,
            module: AUDIT_MODULE,
            entityType: 'OrderPromotion',
            entityId: entityId != null ? String(entityId) : null,
            description,
            oldValues,
            newValues,
            ipAddress: req.ip ?? null,
            userAgent: req.get('user-agent') ?? null,
            requestId: req.id ?? req.requestId ?? null
        });
    } catch (auditError) {
        console.error(
            'Order promotion audit logging failed:',
            auditError.message
        );
    }
};

const getOrderPromotionIncludes = () => [
    {
        model: Order,
        as: 'order',
        attributes: ['id', 'order_number', 'customer_id', 'status']
    },
    {
        model: Promotion,
        as: 'promotion'
    }
];

const validateDiscountAmount = (value) => {
    if (value === undefined || value === null || value === '') {
        return false;
    }

    const amount = Number(value);

    return Number.isFinite(amount) && amount >= 0;
};

// GET /api/order-promotions
exports.getAllOrderPromotions = async (req, res) => {
    try {
        const orderPromotions = await OrderPromotion.findAll({
            include: getOrderPromotionIncludes(),
            order: [['id', 'DESC']]
        });

        await auditOrderPromotion(req, {
            action: 'ORDER_PROMOTION_LIST_VIEWED',
            description: 'Retrieved order promotion records'
        });

        return res.status(200).json({
            message: 'Order promotions retrieved successfully',
            data: orderPromotions
        });
    } catch (error) {
        console.error('Get order promotions error:', error);

        await auditOrderPromotion(req, {
            action: 'ORDER_PROMOTION_LIST_FAILED',
            description: 'Failed to retrieve order promotions'
        });

        return res.status(500).json({
            message: 'Failed to retrieve order promotions'
        });
    }
};

// GET /api/order-promotions/:id
exports.getOrderPromotionById = async (req, res) => {
    const { id } = req.params;

    try {
        const orderPromotion = await OrderPromotion.findByPk(id, {
            include: getOrderPromotionIncludes()
        });

        if (!orderPromotion) {
            await auditOrderPromotion(req, {
                action: 'ORDER_PROMOTION_NOT_FOUND',
                entityId: id,
                description: 'Requested order promotion was not found'
            });

            return res.status(404).json({
                message: 'Order promotion not found'
            });
        }

        await auditOrderPromotion(req, {
            action: 'ORDER_PROMOTION_VIEWED',
            entityId: orderPromotion.id,
            description: 'Retrieved an order promotion'
        });

        return res.status(200).json({
            message: 'Order promotion retrieved successfully',
            data: orderPromotion
        });
    } catch (error) {
        console.error('Get order promotion error:', error);

        await auditOrderPromotion(req, {
            action: 'ORDER_PROMOTION_VIEW_FAILED',
            entityId: id,
            description: 'Failed to retrieve order promotion'
        });

        return res.status(500).json({
            message: 'Failed to retrieve order promotion'
        });
    }
};

// POST /api/order-promotions
exports.createOrderPromotion = async (req, res) => {
    return res.status(405).json({
        message: 'Direct mutation is disabled. Use the authorized workflow.'
    });
};

// PUT /api/order-promotions/:id
exports.updateOrderPromotion = async (req, res) => {
    return res.status(405).json({
        message: 'Direct mutation is disabled. Use the authorized workflow.'
    });
};

// DELETE /api/order-promotions/:id
exports.deleteOrderPromotion = async (req, res) => {
    return res.status(405).json({
        message: 'Direct mutation is disabled. Use the authorized workflow.'
    });
};
