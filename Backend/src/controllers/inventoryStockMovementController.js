const inventoryModels = require('../models');
const { orderHasCombos } = require('../services/comboCheckout');
const { readStockAvailability, stockDecimal } = require('../services/stockAvailability');
const {
    sequelize,
    InventoryStockMovement,
    InventoryStock,
    Item,
    InventoryLocation,
    User,
    ItemVariant
} = inventoryModels;
const { Op } = require('sequelize');
const { recordAuditLog } = require('../services/auditLogService');


// GET ALL STOCK MOVEMENTS
const getInventoryStockMovements = async (req, res) => {
    try {
        const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
        const pageSize = Math.min(100, Math.max(1, Number.parseInt(req.query.pageSize ?? req.query.limit, 10) || 25));
        const paginationEnabled = req.query.page !== undefined || req.query.pageSize !== undefined || req.query.limit !== undefined;
        const where = {};
        const search = String(req.query.search || '').trim();
        if (search) where[Op.or] = [
            { '$item.item_code$': { [Op.like]: `%${search}%` } },
            { '$item.item_name$': { [Op.like]: `%${search}%` } },
            { '$location.code$': { [Op.like]: `%${search}%` } },
            { '$location.name$': { [Op.like]: `%${search}%` } },
            { reference_type: { [Op.like]: `%${search}%` } },
            { reference_id: { [Op.like]: `%${search}%` } },
            { '$creator.email$': { [Op.like]: `%${search}%` } },
        ];
        if (req.query.type && req.query.type !== 'all') where.movement_type = req.query.type;
        const result = await InventoryStockMovement.findAndCountAll({
            where,
            include: [
                {
                    model: Item,
                    as: 'item',
                    attributes: [
                        'id',
                        'item_code',
                        'item_name'
                    ]
                },
                {
                    model: InventoryLocation,
                    as: 'location',
                    attributes: [
                        'id',
                        'code',
                        'name',
                        'location_type'
                    ]
                },
                {
                    model: User,
                    as: 'creator',
                    attributes: [
                        'id',
                        'email'
                    ]
                }
            ],
            order: [['id', 'DESC']], limit: paginationEnabled ? pageSize : undefined, offset: paginationEnabled ? (page - 1) * pageSize : undefined, distinct: true
        });
        const movements = result.rows;

        return res.status(200).json({
            message: 'Inventory stock movements retrieved successfully',
            data: movements,
            pagination: { page, pageSize, total: result.count, totalPages: Math.ceil(result.count / pageSize) }
        });

    } catch (error) {
        console.error(
            'Get inventory stock movements error:',
            error
        );

        return res.status(500).json({
            message: 'Failed to retrieve inventory stock movements'
        });
    }
};


// GET STOCK MOVEMENT BY ID
const getInventoryStockMovementById = async (req, res) => {
    try {
        const { id } = req.params;

        const movement = await InventoryStockMovement.findByPk(id, {
            include: [
                {
                    model: Item,
                    as: 'item',
                    attributes: [
                        'id',
                        'item_code',
                        'item_name'
                    ]
                },
                {
                    model: InventoryLocation,
                    as: 'location',
                    attributes: [
                        'id',
                        'code',
                        'name',
                        'location_type'
                    ]
                },
                {
                    model: User,
                    as: 'creator',
                    attributes: [
                        'id',
                        'email'
                    ]
                }
            ]
        });

        if (!movement) {
            return res.status(404).json({
                message: 'Inventory stock movement not found'
            });
        }

        return res.status(200).json({
            message: 'Inventory stock movement retrieved successfully',
            data: movement
        });

    } catch (error) {
        console.error(
            'Get inventory stock movement error:',
            error
        );

        return res.status(500).json({
            message: 'Failed to retrieve inventory stock movement'
        });
    }
};


// CREATE STOCK MOVEMENT
const createInventoryStockMovement = async (req, res) => {
    let transaction;

    try {
        transaction = await sequelize.transaction();
   const {
    item_id,
    variant_id,
    location_id,
    destination_location_id,
    movement_type,
    quantity,
    reference_type,
    reference_id,
    notes
} = req.body;

        if (movement_type === 'customer_return' && reference_type === 'order' &&
            /^[1-9][0-9]{0,19}$/.test(String(reference_id)) &&
            await orderHasCombos(inventoryModels, reference_id, transaction)) {
            await transaction.rollback();
            return res.status(409).json({ message: 'Combo order stock returns require the approved restoration workflow.' });
        }

        // Check item
        const item = await Item.findByPk(item_id, {
            transaction
        });

        if (!item) {
            await transaction.rollback();

            return res.status(404).json({
                message: 'Item not found'
            });
        }

        // A stock movement must always belong to an active variant of this item.
if (
    variant_id === undefined ||
    variant_id === null ||
    variant_id === '' ||
    !Number.isSafeInteger(Number(variant_id)) ||
    Number(variant_id) <= 0
) {
    await transaction.rollback();
    return res.status(400).json({
        message: 'A valid variant is required for every stock movement.'
    });
}

        const paired = destination_location_id != null;
        if (paired && (movement_type !== 'transfer_out' ||
            !/^[1-9][0-9]*$/.test(String(destination_location_id)) ||
            !/^[1-9][0-9]*$/.test(String(location_id)) ||
            String(destination_location_id) === String(location_id))) {
            await transaction.rollback();
            return res.status(400).json({ message: 'Select a different destination for a stock transfer.' });
        }

        // Lock both locations before their stock rows, ordered by location ID.
        const locationIds = paired
            ? [location_id, destination_location_id].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1)
            : [location_id];
        for (const locationId of locationIds) {
            const location = await InventoryLocation.findByPk(locationId, { transaction, lock: transaction.LOCK.UPDATE });
            if (!location || (paired && !location.is_active)) {
                await transaction.rollback();
                return res.status(404).json({ message: paired ? 'Transfer location not found or inactive' : 'Inventory location not found' });
            }
        }

const variant = await ItemVariant.findOne({
    where: {
        id: Number(variant_id),
        item_id: item.id
    },
    transaction,
    lock: transaction.LOCK.UPDATE
});

if (!variant) {
    await transaction.rollback();
    return res.status(400).json({
        message: 'The selected variant does not belong to this item.'
    });
}

if (!variant.is_active) {
    await transaction.rollback();
    return res.status(409).json({
        message: 'Stock movements cannot be recorded for inactive variants.'
    });
}

        if (!/^\d{1,12}(\.\d{1,3})?$/.test(String(quantity)) || Number(quantity) <= 0) {
            await transaction.rollback();

            return res.status(400).json({
                message: 'Quantity must be positive with at most three decimal places'
            });
        }
        const { stockQuantityUnits } = require('../services/gatewayStockReservationService');
        const movementUnits = stockQuantityUnits(quantity);

        // Validate movement type

        const validMovementTypes = [
            'purchase',
            'goods_receipt',
            'sale',
            'customer_return',
            'supplier_return',
            'adjustment',
            'transfer_in',
            'transfer_out'
        ];

        if (!validMovementTypes.includes(movement_type)) {
            await transaction.rollback();

            return res.status(400).json({
                message: 'Invalid movement type'
            });
        }


        let quantityChange = 0n;

        switch (movement_type) {
            case 'purchase':
            case 'goods_receipt':
            case 'customer_return':
            case 'transfer_in':
                quantityChange = movementUnits;
                break;

            case 'sale':
            case 'supplier_return':
            case 'transfer_out':
                quantityChange = -movementUnits;
                break;

            case 'adjustment':
                await transaction.rollback();

                return res.status(400).json({
                    message: 'Use a dedicated stock adjustment flow to specify the adjustment direction'
                });
        }

        const stocks = new Map();
        for (const locationId of locationIds) {
            let row = await InventoryStock.findOne({
                where: { item_id, variant_id, location_id: locationId },
                transaction, lock: transaction.LOCK.UPDATE
            });
            if (!row) {
                row = await InventoryStock.create({
                    item_id, variant_id: Number(variant_id), location_id: locationId,
                    quantity_on_hand: 0, quantity_reserved: 0
                }, { transaction });
            }
            if (paired && !row.is_active) {
                await transaction.rollback();
                return res.status(409).json({ message: 'Stock transfers require active inventory records.' });
            }
            stocks.set(String(locationId), row);
        }
        const stock = stocks.get(String(location_id));

        const previousQuantity = Number(stock.quantity_on_hand);

        const newUnits = stockQuantityUnits(stock.quantity_on_hand) + quantityChange;
        const balances = await readStockAvailability(inventoryModels, [...stocks.values()], transaction, { current: true });
        const sourceBalance = balances.find(balance => balance.stock === stock);
        const destination = paired ? stocks.get(String(destination_location_id)) : null;
        const destinationUnits = destination ? stockQuantityUnits(destination.quantity_on_hand) + movementUnits : 0n;
        const destinationBalance = balances.find(balance => balance.stock === destination);
        if (newUnits < sourceBalance.reserved + sourceBalance.allocated ||
            newUnits >= 10n ** 15n || destinationUnits >= 10n ** 15n ||
            (destinationBalance && destinationUnits < destinationBalance.reserved + destinationBalance.allocated)) {
            await transaction.rollback();

            return res.status(400).json({
                message: 'Stock movement would consume reserved or allocated stock, or exceed the supported quantity'
            });
        }
        const newQuantity = Number(newUnits) / 1000;

        // Update stock
        await stock.update(
            {
                quantity_on_hand: stockDecimal(newUnits)
            },
            {
                transaction
            }
        );

        // Create movement
   const movement = await InventoryStockMovement.create(
    {
        item_id,
        variant_id: Number(variant_id),
        location_id,
        movement_type,
        quantity,
        reference_type,
        reference_id,
        notes,
        created_by: req.user.id,
        created_at: new Date()
    },
    { transaction }
);


        if (destination) {
            await destination.update({ quantity_on_hand: stockDecimal(destinationUnits) }, { transaction });
            await InventoryStockMovement.create({
                item_id,
                variant_id: Number(variant_id),
                location_id: destination_location_id,
                movement_type: 'transfer_in',
                quantity,
                reference_type: 'inventory_transfer',
                reference_id: movement.id,
                notes,
                created_by: req.user.id,
                created_at: new Date()
            }, { transaction });
        }

        await recordAuditLog({
            userId: req.user
                ? (req.user.id ?? req.user.userId)
                : null,
            action: 'INVENTORY_STOCK_MOVEMENT_CREATED',
            module: 'inventory',
            entityType: 'inventory_stock_movement',
            entityId: movement.id,
            description: `Stock movement ${movement_type} recorded for item ${item_id} at location ${location_id}`,
            oldValues: {
                quantity_on_hand: previousQuantity
            },
            newValues: {
                quantity_on_hand: newQuantity,
                movement_type,
                quantity: Number(quantity),
                reference_type: reference_type ?? null,
                reference_id: reference_id ?? null
            },
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            requestId: req.id || null,
            transaction
        });


        // Commit transaction
        await transaction.commit();

        // Retrieve complete movement
        const createdMovement =
            await InventoryStockMovement.findByPk(
                movement.id,
                {
                    include: [
                        {
                            model: Item,
                            as: 'item',
                            attributes: [
                                'id',
                                'item_code',
                                'item_name'
                            ]
                        },
                        {
                            model: InventoryLocation,
                            as: 'location',
                            attributes: [
                                'id',
                                'code',
                                'name',
                                'location_type'
                            ]
                        },
                        {
                            model: User,
                            as: 'creator',
                            attributes: [
                                'id',
                                'email'
                            ]
                        }
                    ]
                }
            );

        return res.status(201).json({
            message: 'Inventory stock movement created successfully',
            data: {
                movement: createdMovement,
                stock: {
                    item_id: stock.item_id,
                    location_id: stock.location_id,
                    quantity_on_hand: newQuantity
                }
            }
        });

    } catch (error) {
        if (transaction && !transaction.finished) {
            await transaction.rollback();
        }

        console.error(
            'Create inventory stock movement error:',
            error
        );

        return res.status(500).json({
            message: 'Failed to create inventory stock movement'
        });
    }
};


module.exports = {
    getInventoryStockMovements,
    getInventoryStockMovementById,
    createInventoryStockMovement
};
