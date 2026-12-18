'use strict';

module.exports = (sequelize, D) => {
    const Model = sequelize.define('ComboOfferItemVariant', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        combo_offer_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        combo_offer_item_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        item_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        variant_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        image_id: { type: D.BIGINT.UNSIGNED, allowNull: true },
        price_addition: { type: D.DECIMAL(15, 2), allowNull: false, defaultValue: 0 },
        is_enabled: { type: D.BOOLEAN, allowNull: false, defaultValue: true },
        created_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
        updated_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
    }, { tableName: 'combo_offer_item_variants', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    Model.associate = models => {
        Model.belongsTo(models.ComboOfferItem, { foreignKey: 'combo_offer_item_id', as: 'component', constraints: false });
        Model.belongsTo(models.ItemVariant, { foreignKey: 'variant_id', as: 'variant', constraints: false });
        Model.hasMany(models.ComboStockAllocation, { foreignKey: 'combo_offer_item_variant_id', as: 'allocations', constraints: false });
    };
    return Model;
};
