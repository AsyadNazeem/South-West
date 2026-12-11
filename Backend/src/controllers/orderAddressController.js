'use strict';

const { OrderAddress, Order } = require('../models');
const { recordAuditLog } = require('../services/auditLogService');

const AUDIT_MODULE = 'ORDER_ADDRESS';

const getActorId = (req) =>
    req.user?.id ?? req.user?.user_id ?? null;

const getAddressSnapshot = (address) => {
    if (!address) return null;

    return {
        id: address.id,
        order_id: address.order_id,
        address_type: address.address_type
    };
};

const auditOrderAddress = async (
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
            entityType: 'OrderAddress',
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
            'Order address audit logging failed:',
            auditError.message
        );
    }
};

const getOrderAddressInclude = () => [
    {
        model: Order,
        as: 'order',
        attributes: [
            'id',
            'order_number',
            'customer_id',
            'order_date',
            'status'
        ]
    }
];

// Get all order addresses
const getOrderAddresses = async (req, res) => {
    try {
        const addresses = await OrderAddress.findAll({
            include: getOrderAddressInclude(),
            order: [['id', 'ASC']]
        });

        await auditOrderAddress(req, {
            action: 'ORDER_ADDRESS_LIST_VIEWED',
            description: 'Retrieved order address records'
        });

        return res.status(200).json({
            message: 'Order addresses retrieved successfully',
            data: addresses
        });
    } catch (error) {
        console.error('Get order addresses error:', error);

        await auditOrderAddress(req, {
            action: 'ORDER_ADDRESS_LIST_FAILED',
            description: 'Failed to retrieve order addresses'
        });

        return res.status(500).json({
            message: 'Failed to retrieve order addresses'
        });
    }
};

// Get single order address
const getOrderAddressById = async (req, res) => {
    const { id } = req.params;

    try {
        const address = await OrderAddress.findByPk(id, {
            include: getOrderAddressInclude()
        });

        if (!address) {
            await auditOrderAddress(req, {
                action: 'ORDER_ADDRESS_NOT_FOUND',
                entityId: id,
                description: 'Requested order address was not found'
            });

            return res.status(404).json({
                message: 'Order address not found'
            });
        }

        await auditOrderAddress(req, {
            action: 'ORDER_ADDRESS_VIEWED',
            entityId: address.id,
            description: 'Retrieved an order address'
        });

        return res.status(200).json({
            message: 'Order address retrieved successfully',
            data: address
        });
    } catch (error) {
        console.error('Get order address error:', error);

        await auditOrderAddress(req, {
            action: 'ORDER_ADDRESS_VIEW_FAILED',
            entityId: id,
            description: 'Failed to retrieve order address'
        });

        return res.status(500).json({
            message: 'Failed to retrieve order address'
        });
    }
};

// Create order address
const createOrderAddress = async (req, res) => {
    return res.status(405).json({
        message: 'Direct mutation is disabled. Use the authorized workflow.'
    });
};

// Update order address
const updateOrderAddress = async (req, res) => {
    return res.status(405).json({
        message: 'Direct mutation is disabled. Use the authorized workflow.'
    });
};

// Delete order address
const deleteOrderAddress = async (req, res) => {
    return res.status(405).json({
        message: 'Direct mutation is disabled. Use the authorized workflow.'
    });
};

module.exports = {
    getOrderAddresses,
    getOrderAddressById,
    createOrderAddress,
    updateOrderAddress,
    deleteOrderAddress
};
