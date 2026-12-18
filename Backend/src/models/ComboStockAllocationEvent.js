'use strict';

module.exports = (sequelize, D) => {
    const Model = sequelize.define('ComboStockAllocationEvent', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        allocation_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        event_type: { type: D.ENUM('allocate', 'increase', 'decrease', 'release'), allowNull: false },
        requested_quantity: { type: D.DECIMAL(15, 3), allowNull: true },
        quantity_delta: { type: D.DECIMAL(15, 3), allowNull: false },
        quantity_after: { type: D.DECIMAL(15, 3), allowNull: false },
        operation_key: { type: D.STRING(100), allowNull: false },
        reason: { type: D.STRING(255), allowNull: true },
        created_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
    }, { tableName: 'combo_stock_allocation_events', timestamps: true, createdAt: 'created_at', updatedAt: false });

    Model.associate = models => {
        Model.belongsTo(models.ComboStockAllocation, { foreignKey: 'allocation_id', as: 'allocation', constraints: false });
        Model.belongsTo(models.User, { foreignKey: 'created_by', as: 'creator', constraints: false });
    };
    return Model;
};
