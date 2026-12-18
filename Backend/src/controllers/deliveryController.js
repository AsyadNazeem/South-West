'use strict';

const { orderHasCombos } = require('../services/comboCheckout');

const { Op } = require('sequelize');
const {
    createGatewayFinancialGuard
} = require('../services/gatewayFinancialGuard');
const {
    sequelize,
    Delivery,
    Order,
    Invoice,
    Payment,
    Customer,
    DeliveryStatusHistory,
    Notification
} = require('../models');

const { recordAuditLog } = require('../services/auditLogService');
const {
    sendDeliveryTrackingEmail,
    sendOrderStatusEmail
} = require('../services/emailService');
const { loadOrderInvoiceData, getOrderInvoiceAttachment } = require('../services/invoicePdfService');
const { buildOrderPhoneSearch } = require('../utils/orderPhoneSearch');

const ORDER_DELIVERED_LABEL = 'Order Completed';

const AUDIT_MODULE = 'DELIVERY';

function getActorId(req) {
    return req.user?.id ?? req.user?.user_id ?? null;
}

// Capture operational fields only; avoid logging recipient contact details.
function getDeliverySnapshot(delivery) {
    if (!delivery) return null;

    return {
        id: delivery.id,
        delivery_reference: delivery.delivery_reference,
        order_id: delivery.order_id,
        delivery_method: delivery.delivery_method,
        delivery_status: delivery.delivery_status,
        delivery_charge: delivery.delivery_charge,
        tracking_number: delivery.tracking_number,
        courier_name: delivery.courier_name,
        expected_delivery_date: delivery.expected_delivery_date,
        dispatched_at: delivery.dispatched_at,
        delivered_at: delivery.delivered_at
    };
}

// Best-effort audit logging so audit failures don't break delivery operations.
async function auditDeliveryAction(req, {
    action,
    entityId = null,
    description,
    oldValues = null,
    newValues = null
}) {
    try {
        await recordAuditLog({
            userId: getActorId(req),
            action,
            module: AUDIT_MODULE,
            entityType: 'Delivery',
            entityId: entityId == null ? null : String(entityId),
            description,
            oldValues,
            newValues,
            ipAddress: req.ip ?? null,
            userAgent: req.get?.('user-agent') ?? null,
            requestId: req.id ?? req.requestId ?? null
        });
    } catch (error) {
        console.error('Delivery audit logging failed:', error.message);
    }
}

// Get all deliveries
exports.getAllDeliveries = async (req, res) => {
    try {
        const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
        const pageSize = Math.min(100, Math.max(1, Number.parseInt(req.query.pageSize ?? req.query.limit, 10) || 25));
        const paginationEnabled = req.query.page !== undefined || req.query.pageSize !== undefined || req.query.limit !== undefined;
        const search = String(req.query.search || '').trim();
        const where = {};
        let replacements;
        if (search) {
            where[Op.or] = [
                { delivery_reference: { [Op.like]: `%${search}%` } },
                { tracking_number: { [Op.like]: `%${search}%` } },
                { courier_name: { [Op.like]: `%${search}%` } },
                { recipient_name: { [Op.like]: `%${search}%` } },
                { recipient_phone: { [Op.like]: `%${search}%` } },
                { '$order.order_number$': { [Op.like]: `%${search}%` } },
            ];
            const phoneSearch = buildOrderPhoneSearch(search, {
                orderAlias: 'order',
                directPhoneColumns: ['Delivery.recipient_phone'],
                replacementPrefix: 'deliveryPhone'
            });
            if (phoneSearch) where[Op.or].push(phoneSearch.condition);
            replacements = phoneSearch?.replacements;
        }
        if (req.query.status) where.delivery_status = req.query.status;
        if (req.query.method) where.delivery_method = req.query.method;
        const result = await Delivery.findAndCountAll({
            where,
            include: [
                {
                    model: Order,
                    as: 'order'
                },
                {
                    model: DeliveryStatusHistory,
                    as: 'statusHistory',
                    separate: true
                }
            ],
            order: [['id', 'DESC']],
            limit: paginationEnabled ? pageSize : undefined,
            offset: paginationEnabled ? (page - 1) * pageSize : undefined,
            distinct: true,
            subQuery: false,
            replacements
        });
        const deliveries = result.rows;

        await auditDeliveryAction(req, {
            action: 'DELIVERY_LIST_VIEWED',
            description: 'Deliveries list retrieved',
            newValues: {
                returned_count: deliveries.length
            }
        });

        return res.status(200).json({
            message: 'Deliveries retrieved successfully',
            data: deliveries,
            pagination: { page, pageSize, total: result.count, totalPages: Math.ceil(result.count / pageSize) }
        });
    } catch (error) {
        console.error('Get deliveries error:', {
            name: error?.name || 'Error',
            code: error?.parent?.code || error?.original?.code || null,
            requestId: req.id || req.requestId || null
        });

        await auditDeliveryAction(req, {
            action: 'DELIVERY_LIST_VIEW_FAILED',
            description: 'Failed to retrieve deliveries list'
        });

        return res.status(500).json({
            message: 'Failed to retrieve deliveries'
        });
    }
};

// Get delivery by ID
exports.getDeliveryById = async (req, res) => {
    const { id } = req.params;

    try {
        const delivery = await Delivery.findByPk(id, {
            include: [
                {
                    model: Order,
                    as: 'order'
                },
                {
                    model: DeliveryStatusHistory,
                    as: 'statusHistory'
                }
            ]
        });

        if (!delivery) {
            await auditDeliveryAction(req, {
                action: 'DELIVERY_DETAIL_NOT_FOUND',
                entityId: id,
                description: `Delivery ${id} was not found`
            });

            return res.status(404).json({
                message: 'Delivery not found'
            });
        }

        await auditDeliveryAction(req, {
            action: 'DELIVERY_DETAIL_VIEWED',
            entityId: delivery.id,
            description: `Delivery ${delivery.id} details retrieved`,
            newValues: {
                delivery_id: delivery.id,
                order_id: delivery.order_id,
                delivery_status: delivery.delivery_status
            }
        });

        return res.status(200).json({
            message: 'Delivery retrieved successfully',
            data: delivery
        });
    } catch (error) {
        console.error('Get delivery error:', error);

        await auditDeliveryAction(req, {
            action: 'DELIVERY_DETAIL_VIEW_FAILED',
            entityId: id,
            description: `Failed to retrieve delivery ${id}`
        });

        return res.status(500).json({
            message: 'Failed to retrieve delivery'
        });
    }
};


// Update delivery
exports.updateDelivery = async (req, res) => {
    const { id } = req.params;
    let transaction;
    let emailPayload = null;
    let committed = false;
    let updatedDelivery;
    let completionEmailPayload = null;
    let completedOrderSnapshot = null;

    try {
        transaction = await sequelize.transaction();

        // Discover the parent before taking any delivery row lock.
        const deliveryIdentity = await Delivery.findByPk(id, {
            attributes: ['id', 'order_id'],
            transaction
        });

        const lockedOrder = deliveryIdentity
            ? await Order.findByPk(deliveryIdentity.order_id, {
                transaction,
                lock: transaction.LOCK.UPDATE
            })
            : null;

        const delivery = lockedOrder
            ? await Delivery.findByPk(id, {
                transaction,
                lock: transaction.LOCK.UPDATE
            })
            : null;

        // Revalidate the association after acquiring both locks.
        if (delivery &&
            String(delivery.order_id) !== String(lockedOrder.id)) {
            await transaction.rollback();
            transaction = null;

            return res.status(409).json({
                message: 'Delivery association requires review.',
                code: 'DELIVERY_ASSOCIATION_CHANGED'
            });
        }

        if (!delivery) {
            await transaction.rollback();
            transaction = null;

            await auditDeliveryAction(req, {
                action: 'DELIVERY_UPDATE_REJECTED',
                entityId: id,
                description: `Update rejected because delivery ${id} was not found`
            });

            return res.status(404).json({
                message: 'Delivery not found'
            });
        }

        // Existing deliveries cannot be reassigned to another order.
        if (
            req.body?.order_id !== undefined &&
            String(req.body.order_id) !== String(delivery.order_id)
        ) {
            await transaction.rollback();
            transaction = null;

            await auditDeliveryAction(req, {
                action: 'DELIVERY_UPDATE_REJECTED',
                entityId: id,
                description: 'Changing the order linked to a delivery is not permitted'
            });

            return res.status(400).json({
                message: 'A delivery cannot be reassigned to another order.'
            });
        }

        const oldValues = getDeliverySnapshot(delivery);

        const allowedFields = [
            'delivery_reference',
            'order_id',
            'delivery_method',
            'delivery_status',
            'recipient_name',
            'recipient_phone',
            'address_line_1',
            'address_line_2',
            'city',
            'state',
            'postal_code',
            'country',
            'delivery_charge',
            'tracking_number',
            'courier_name',
            'expected_delivery_date',
            'dispatched_at',
            'delivered_at',
            'notes'
        ];

        const updates = {};

        for (const field of allowedFields) {
            if (Object.prototype.hasOwnProperty.call(req.body, field)) {
                updates[field] = req.body[field];
            }
        }

        if (Object.keys(updates).length === 0) {
            await transaction.rollback();
            transaction = null;

            return res.status(400).json({
                message: 'No valid delivery fields provided'
            });
        }

        if (
            updates.delivery_reference &&
            updates.delivery_reference !== delivery.delivery_reference
        ) {
            const existingReference = await Delivery.findOne({
                where: { delivery_reference: updates.delivery_reference },
                transaction
            });

            if (existingReference) {
                await transaction.rollback();
                transaction = null;

                await auditDeliveryAction(req, {
                    action: 'DELIVERY_UPDATE_REJECTED',
                    entityId: id,
                    description: 'Delivery reference already exists',
                    oldValues
                });

                return res.status(409).json({
                    message: 'Delivery reference already exists'
                });
            }
        }

        if (
            updates.order_id !== undefined &&
            String(updates.order_id) !== String(delivery.order_id)
        ) {
            const order = await Order.findByPk(updates.order_id, {
                transaction
            });

            if (!order) {
                await transaction.rollback();
                transaction = null;

                return res.status(404).json({
                    message: 'Order not found'
                });
            }
        }

        const validStatuses = new Set([
            'pending',
            'processing',
            'ready_for_dispatch',
            'dispatched',
            'in_transit',
            'out_for_delivery',
            'delivered',
            'failed',
            'cancelled',
            'returned'
        ]);

        if (
            updates.delivery_status !== undefined &&
            !validStatuses.has(updates.delivery_status)
        ) {
            await transaction.rollback();
            transaction = null;

            await auditDeliveryAction(req, {
                action: 'DELIVERY_UPDATE_REJECTED',
                entityId: id,
                description: 'Update rejected because the delivery status is invalid'
            });

            return res.status(400).json({
                message: 'Invalid delivery status.'
            });
        }
        
        const previousStatus = delivery.delivery_status;
        const nextStatus =
            updates.delivery_status !== undefined
                ? updates.delivery_status
                : previousStatus;

        const comboOrder = await orderHasCombos(require('../models'), delivery.order_id, transaction);
        if (comboOrder && ['cancelled', 'returned'].includes(nextStatus)) {
            await transaction.rollback();
            transaction = null;
            return res.status(409).json({ message: 'Combo delivery cancellation and returns require the approved restoration workflow.' });
        }

        const isNewDispatch =
            nextStatus === 'dispatched' &&
            previousStatus !== 'dispatched';

        if (nextStatus === 'dispatched') {
            const trackingNumber =
                updates.tracking_number !== undefined
                    ? updates.tracking_number
                    : delivery.tracking_number;

            const courierName =
                updates.courier_name !== undefined
                    ? updates.courier_name
                    : delivery.courier_name;

            if (
                typeof trackingNumber !== 'string' ||
                !trackingNumber.trim() ||
                typeof courierName !== 'string' ||
                !courierName.trim()
            ) {
                await transaction.rollback();
                transaction = null;

                await auditDeliveryAction(req, {
                    action: 'DELIVERY_DISPATCH_REJECTED',
                    entityId: id,
                    description: 'Dispatch requires a tracking number and courier',
                    oldValues
                });

                return res.status(400).json({
                    message: 'Enter a tracking number and courier before dispatching.'
                });
            }

            updates.tracking_number = trackingNumber.trim();
            updates.courier_name = courierName.trim();

            if (isNewDispatch && !updates.dispatched_at) {
                updates.dispatched_at = new Date();
            }
        }

        if (nextStatus === 'delivered' && !delivery.delivered_at &&
            !updates.delivered_at) {
            updates.delivered_at = new Date();
        }

        // Never allow delivery mutations to bypass gateway verification.
        const financialGuard = createGatewayFinancialGuard({
            models: require('../models')
        });

        const financialDecision = await financialGuard.inspect({
            order: lockedOrder,
            operation: ['cancelled', 'returned'].includes(nextStatus)
                ? 'cancel'
                : 'fulfill',
            transaction
        });

        if (!financialDecision.allowed) {
            await transaction.rollback();
            transaction = null;

            return res.status(409).json({
                message: 'Delivery update requires financial review.',
                code: 'DELIVERY_FINANCIAL_REVIEW_REQUIRED',
                reason: financialDecision.reason
            });
        }

        await delivery.update(updates, { transaction });

        if (previousStatus !== delivery.delivery_status) {
            await DeliveryStatusHistory.create(
                {
                    delivery_id: delivery.id,
                    status: delivery.delivery_status,
                    notes:
                        typeof req.body.status_notes === 'string'
                            ? req.body.status_notes.trim() || null
                            : `Delivery status changed from ${previousStatus} to ${delivery.delivery_status}`,
                    changed_by: getActorId(req)
                },
                { transaction }
            );
        }

        // Automatically complete the order when every associated delivery
        // has reached delivered. Keep this inside the delivery transaction.
        let order = null;

        if (
            previousStatus !== 'delivered' &&
            delivery.delivery_status === 'delivered'
        ) {
            order = await Order.findByPk(delivery.order_id, {
                include: [
                    {
                        model: Customer,
                        as: 'customer',
                        attributes: ['id', 'first_name', 'last_name', 'email']
                    }
                ],
                transaction,
                lock: transaction.LOCK.UPDATE
            });

            if (order) {
                // A courier's successful delivery confirmation means COD
                // has been collected. The admin records this by setting
                // the delivery status to delivered.
                const orderPayments = await Payment.findAll({
                    where: { order_id: order.id },
                    transaction,
                    lock: transaction.LOCK.UPDATE
                });

                const codPayments = orderPayments.filter(
                    record =>
                        record.payment_method === 'cash' &&
                        ['unpaid', 'partially_paid'].includes(record.payment_status)
                );

                for (const codPayment of codPayments) {
                    await codPayment.update({
                        payment_status: 'paid',
                        payment_date: new Date(),
                        processed_by: getActorId(req)
                    }, { transaction });
                }

                if (orderPayments.some(record => record.payment_method === 'cash')) {
                    const confirmedAmountCents = orderPayments.reduce(
                        (total, record) => {
                            const status = codPayments.includes(record)
                                ? 'paid'
                                : record.payment_status;

                            if (status !== 'paid') return total;

                            return total + Math.round(
                                Number(record.amount || 0) * 100
                            );
                        },
                        0
                    );

                    const orderTotalCents = Math.round(
                        Number(order.total_amount || 0) * 100
                    );

                    if (confirmedAmountCents > orderTotalCents) {
                        const error = new Error(
                            'COD confirmation would cause the order to be overpaid.'
                        );
                        error.statusCode = 409;
                        throw error;
                    }

                    let nextPaymentStatus = 'unpaid';

                    if (
                        confirmedAmountCents > 0 &&
                        confirmedAmountCents < orderTotalCents
                    ) {
                        nextPaymentStatus = 'partially_paid';
                    } else if (
                        orderTotalCents > 0 &&
                        confirmedAmountCents === orderTotalCents
                    ) {
                        nextPaymentStatus = 'paid';
                    }

                    if (order.payment_status !== nextPaymentStatus) {
                        const previousPaymentStatus = order.payment_status;
                        await order.update(
                            { payment_status: nextPaymentStatus },
                            { transaction, fields: ['payment_status'] }
                        );
                        await recordAuditLog({
                            userId: getActorId(req),
                            action: 'ORDER_PAYMENT_STATUS_AUTO_UPDATED',
                            module: 'orders',
                            entityType: 'order',
                            entityId: order.id,
                            description: `Order ${order.order_number} payment status changed after COD delivery confirmation`,
                            oldValues: { payment_status: previousPaymentStatus },
                            newValues: {
                                payment_status: nextPaymentStatus,
                                trigger: 'cod_delivery_confirmation'
                            },
                            ipAddress: req.ip || null,
                            userAgent: req.get('user-agent') || null,
                            requestId: req.id || req.requestId || null,
                            transaction
                        });
                    }

                    for (const codPayment of codPayments) {
                        await recordAuditLog({
                            userId: getActorId(req),
                            action: 'COD_PAYMENT_AUTO_CONFIRMED',
                            module: 'payments',
                            entityType: 'payment',
                            entityId: codPayment.id,
                            description:
                                `COD payment ${codPayment.payment_reference} automatically confirmed after delivery`,
                            newValues: {
                                payment_status: 'paid',
                                confirmation_source: 'delivery_status'
                            },
                            ipAddress: req.ip || null,
                            userAgent: req.get('user-agent') || null,
                            requestId: req.id || req.requestId || null,
                            transaction
                        });
                    }
                }
            }

            if (
                order &&
                ['shipped', 'partially_shipped'].includes(order.status)
            ) {
                const orderDeliveries = await Delivery.findAll({
                    where: { order_id: order.id },
                    attributes: ['id', 'delivery_status'],
                    transaction,
                    lock: transaction.LOCK.UPDATE
                });

                const allDeliveriesCompleted =
                    orderDeliveries.length > 0 &&
                    orderDeliveries.every(
                        record => record.delivery_status === 'delivered'
                    );

                if (
                    allDeliveriesCompleted &&
                    order.payment_status === 'paid'
                ) {
                    const previousOrderStatus = order.status;

                    const invoice = await Invoice.findOne({
                        where: { order_id: order.id },
                        transaction,
                        lock: transaction.LOCK.UPDATE
                    });
                    if (invoice && invoice.status !== 'paid') {
                        await invoice.update({
                            status: 'paid',
                            paid_amount: order.total_amount,
                            balance_amount: 0
                        }, { transaction });
                    }

                    await order.update(
                        { status: 'delivered' },
                        { transaction, fields: ['status'] }
                    );

                    if (process.env.REVIEW_EMAIL_ENABLED === 'true') {
                        const reviewOrderId = order.id;

                        transaction.afterCommit(async () => {
                            try {
                                const { scheduleReviewInvitation } = require(
                                    '../services/reviewInvitationService'
                                );

                                await scheduleReviewInvitation(reviewOrderId);
                            } catch {
                                console.error(
                                    '[REVIEW EMAIL] Scheduling failed for order:',
                                    reviewOrderId
                                );
                            }
                        });
                    }

                    if (order.customer) {
                        await Notification.create({
                            customer_id: order.customer.id,
                            type: 'order_status',
                            title: ORDER_DELIVERED_LABEL,
                            message: 'Your order has been completed and delivered.',
                            reference_type: 'order',
                            reference_id: order.id,
                            is_read: false,
                            read_at: null
                        }, { transaction });
                    }

                    await recordAuditLog({
                        userId: getActorId(req),
                        action: 'ORDER_STATUS_AUTO_COMPLETED',
                        module: 'orders',
                        entityType: 'order',
                        entityId: order.id,
                        description:
                            `Order ${order.order_number} automatically changed ` +
                            `from ${previousOrderStatus} to delivered after all deliveries were completed`,
                        oldValues: { status: previousOrderStatus },
                        newValues: {
                            status: 'delivered',
                            trigger: 'all_deliveries_delivered',
                            delivery_ids: orderDeliveries.map(record => record.id)
                        },
                        ipAddress: req.ip || null,
                        userAgent: req.get('user-agent') || null,
                        requestId: req.id || req.requestId || null,
                        transaction
                    });

                    completedOrderSnapshot = {
                        id: order.id,
                        order_number: order.order_number,
                        previous_status: previousOrderStatus,
                        status: 'delivered',
                        customer_name: [
                            order.customer?.first_name,
                            order.customer?.last_name
                        ].filter(Boolean).join(' '),
                        customer_email: order.customer?.email || order.customer_email || null
                    };

                    if (completedOrderSnapshot.customer_email) {
                        completionEmailPayload = {
                            email: completedOrderSnapshot.customer_email,
                            customerName: completedOrderSnapshot.customer_name,
                            orderNumber: order.order_number,
                            statusLabel: ORDER_DELIVERED_LABEL,
                            reason: null,
                            orderId: order.id
                        };
                    }
                }
            }
        }

        if (isNewDispatch) {
            const order = await Order.findByPk(delivery.order_id, {
                include: [
                    {
                        model: Customer,
                        as: 'customer',
                        attributes: ['id', 'first_name', 'last_name', 'email']
                    }
                ],
                transaction
            });

            const customer = order?.customer;

            if (customer?.email || order?.customer_email) {
                emailPayload = {
                    email: customer?.email || order.customer_email,
                    customerName: [
                        customer?.first_name,
                        customer?.last_name
                    ].filter(Boolean).join(' ') || delivery.recipient_name || 'Customer',
                    orderNumber: order.order_number,
                    trackingNumber: delivery.tracking_number,
                    courierName: delivery.courier_name,
                    expectedDeliveryDate: delivery.expected_delivery_date,
                    orderId: order.id
                };
            } else {
                console.warn(
                    `Tracking email skipped for delivery ${delivery.id}: customer email unavailable`
                );
            }
        }

        updatedDelivery = delivery;
        await transaction.commit();
        transaction = null;
        committed = true;

        await auditDeliveryAction(req, {
            action: 'DELIVERY_UPDATED',
            entityId: updatedDelivery.id,
            description: `Delivery ${updatedDelivery.id} updated`,
            oldValues,
            newValues: getDeliverySnapshot(updatedDelivery)
        });

        let emailStatus = 'not_required';
        let orderEmailStatus = 'not_required';

        if (completionEmailPayload && !comboOrder) {
            try {
                const invoiceOrder = await loadOrderInvoiceData(completionEmailPayload.orderId);
                const payment = invoiceOrder?.payments?.find(record => record.payment_status === 'paid') || invoiceOrder?.payments?.[0];
                const invoiceAttachment = await getOrderInvoiceAttachment(
                    completionEmailPayload.orderId,
                    { finalOnly: true }
                );
                await sendOrderStatusEmail({
                    ...completionEmailPayload,
                    orderDetails: invoiceOrder ? {
                        paymentMethod: payment?.payment_method || 'Not provided',
                        paymentStatus: invoiceOrder.payment_status,
                        totalAmount: `LKR ${Number(invoiceOrder.total_amount || 0).toFixed(2)}`,
                        items: (invoiceOrder.items || []).map(item => ({
                            itemId: item.item_id,
                            name: item.item?.item_name || 'Product',
                            variantName: item.variant?.variant_name || '',
                            quantity: item.quantity,
                            lineTotal: `LKR ${Number(item.line_total || 0).toFixed(2)}`
                        })),
                        invoiceAttachment
                    } : undefined
                });
                orderEmailStatus = 'sent';
            } catch (emailError) {
                orderEmailStatus = 'failed';

                console.error(
                    `Automatic order completion email failed for order ${completedOrderSnapshot.order_number}:`,
                    emailError.message
                );

                await auditDeliveryAction(req, {
                    action: 'ORDER_COMPLETION_EMAIL_FAILED',
                    entityId: completedOrderSnapshot.id,
                    description:
                        `Order ${completedOrderSnapshot.order_number} was completed, but the customer email failed`
                });
            }
        } else if (completedOrderSnapshot) {
            orderEmailStatus = comboOrder ? 'suppressed_combo_order' : 'skipped_missing_customer_email';
        }

        if (isNewDispatch && comboOrder) emailStatus = 'suppressed_combo_order';
        if (isNewDispatch && emailPayload && !comboOrder) {
            try {
                const trackingOrder = await loadOrderInvoiceData(emailPayload.orderId);
                const trackingPayment = trackingOrder?.payments?.find(record => record.payment_status === 'paid') || trackingOrder?.payments?.[0];
                await sendDeliveryTrackingEmail({
                    ...emailPayload,
                    orderDetails: trackingOrder ? {
                        paymentMethod: trackingPayment?.payment_method || 'Not provided',
                        paymentStatus: trackingOrder.payment_status,
                        totalAmount: `LKR ${Number(trackingOrder.total_amount || 0).toFixed(2)}`,
                        items: (trackingOrder.items || []).map(item => ({
                            itemId: item.item_id,
                            name: item.item?.item_name || 'Product',
                            variantName: item.variant?.variant_name || '',
                            quantity: item.quantity,
                            lineTotal: `LKR ${Number(item.line_total || 0).toFixed(2)}`
                        }))
                    } : undefined
                });
                emailStatus = 'sent';
            } catch (emailError) {
                emailStatus = 'failed';

                console.error(
                    `Tracking email failed for delivery ${updatedDelivery.id}:`,
                    emailError.message
                );

                await auditDeliveryAction(req, {
                    action: 'DELIVERY_TRACKING_EMAIL_FAILED',
                    entityId: updatedDelivery.id,
                    description: 'Dispatch was saved but the tracking email failed'
                });
            }
        } else if (isNewDispatch) {
            emailStatus = 'skipped_missing_customer_email';

            await auditDeliveryAction(req, {
                action: 'DELIVERY_TRACKING_EMAIL_SKIPPED',
                entityId: updatedDelivery.id,
                description: 'Dispatch was saved but the customer email was unavailable'
            });
        }

        return res.status(200).json({
            message:
                emailStatus === 'failed'
                    ? 'Delivery updated, but the tracking email could not be sent.'
                    : 'Delivery updated successfully',
            data: updatedDelivery,
            tracking_email_status: emailStatus,
            order_status_update: completedOrderSnapshot
                ? {
                    updated: true,
                    order_id: completedOrderSnapshot.id,
                    order_number: completedOrderSnapshot.order_number,
                    previous_status: completedOrderSnapshot.previous_status,
                    status: completedOrderSnapshot.status,
                    email_status: orderEmailStatus
                }
                : {
                    updated: false
                }
        });
    } catch (error) {
        if (transaction && !committed) {
            try {
                await transaction.rollback();
            } catch (rollbackError) {
                console.error('Delivery transaction rollback failed:', rollbackError.message);
            }
        }

        console.error('Update delivery error:', error);

        await auditDeliveryAction(req, {
            action: 'DELIVERY_UPDATE_FAILED',
            entityId: id,
            description: `Unexpected error while updating delivery ${id}`
        });

        const statusCode = Number.isInteger(error.statusCode)
            ? error.statusCode
            : 500;

        return res.status(statusCode).json({
            message: statusCode === 409
                ? error.message
                : 'Failed to update delivery'
        });
    }
};

// Delete delivery
exports.deleteDelivery = async (req, res) => {
    const { id } = req.params;
    let transaction;

    try {
        transaction = await sequelize.transaction();

        const deliveryIdentity = await Delivery.findByPk(id, {
            attributes: ['id', 'order_id'],
            transaction
        });

        const lockedOrder = deliveryIdentity
            ? await Order.findByPk(deliveryIdentity.order_id, {
                transaction,
                lock: transaction.LOCK.UPDATE
            })
            : null;

        const delivery = lockedOrder
            ? await Delivery.findByPk(id, {
                transaction,
                lock: transaction.LOCK.UPDATE
            })
            : null;

        if (!delivery) {
            await transaction.rollback();
            transaction = null;

            await auditDeliveryAction(req, {
                action: 'DELIVERY_DELETE_REJECTED',
                entityId: id,
                description: `Delete rejected because delivery ${id} was not found`
            });

            return res.status(404).json({
                message: 'Delivery not found'
            });
        }

        if (String(delivery.order_id) !== String(lockedOrder.id)) {
            await transaction.rollback();
            transaction = null;

            return res.status(409).json({
                message: 'Delivery association requires review.',
                code: 'DELIVERY_ASSOCIATION_CHANGED'
            });
        }

        const financialGuard = createGatewayFinancialGuard({
            models: require('../models')
        });

        const financialDecision = await financialGuard.inspect({
            order: lockedOrder,
            operation: 'delete',
            transaction
        });

        if (!financialDecision.allowed) {
            await transaction.rollback();
            transaction = null;

            return res.status(409).json({
                message: 'Delivery deletion requires financial review.',
                code: 'DELIVERY_FINANCIAL_REVIEW_REQUIRED',
                reason: financialDecision.reason
            });
        }

        const oldValues = getDeliverySnapshot(delivery);

        await delivery.destroy({ transaction });

        await transaction.commit();
        transaction = null;

        await auditDeliveryAction(req, {
            action: 'DELIVERY_DELETED',
            entityId: delivery.id,
            description: `Delivery ${delivery.id} deleted`,
            oldValues,
            newValues: {
                deleted: true,
                delivery_id: delivery.id,
                order_id: delivery.order_id
            }
        });

        return res.status(200).json({
            message: 'Delivery deleted successfully'
        });
    } catch (error) {
        if (transaction && !transaction.finished) {
            try {
                await transaction.rollback();
            } catch {
                console.error('Delivery deletion rollback failed.');
            }
        }

        console.error('Delete delivery error:', error);

        await auditDeliveryAction(req, {
            action: 'DELIVERY_DELETE_FAILED',
            entityId: id,
            description: `Unexpected error while deleting delivery ${id}`
        });

        return res.status(500).json({
            message: 'Failed to delete delivery'
        });
    }
};
