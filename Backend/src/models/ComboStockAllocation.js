'use strict';

module.exports = (sequelize, D) => {
    const Model = sequelize.define('ComboStockAllocation', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        combo_offer_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        combo_offer_item_variant_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        variant_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        stock_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        available_quantity: { type: D.DECIMAL(15, 3), allowNull: false, defaultValue: 0 },
        created_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
        updated_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
    }, { tableName: 'combo_stock_allocations', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    Model.associate = models => {
        Model.belongsTo(models.ComboOffer, { foreignKey: 'combo_offer_id', as: 'offer', constraints: false });
        Model.belongsTo(models.ComboOfferItemVariant, { foreignKey: 'combo_offer_item_variant_id', as: 'eligibleVariant', constraints: false });
        Model.belongsTo(models.InventoryStock, { foreignKey: 'stock_id', as: 'stock', constraints: false });
        Model.hasMany(models.ComboStockAllocationEvent, { foreignKey: 'allocation_id', as: 'events', constraints: false });
    };
    return Model;
};
