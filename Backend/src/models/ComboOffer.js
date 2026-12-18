'use strict';

module.exports = (sequelize, D) => {
    const Model = sequelize.define('ComboOffer', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        sku: { type: D.STRING(100), allowNull: false },
        slug: { type: D.STRING(191), allowNull: false },
        name: { type: D.STRING(255), allowNull: false },
        description: { type: D.TEXT, allowNull: true },
        packaging_weight: { type: D.DECIMAL(10, 3).UNSIGNED, allowNull: false, defaultValue: 0 },
        packaging_weight_unit: { type: D.ENUM('kg', 'g'), allowNull: false, defaultValue: 'kg' },
        base_price: { type: D.DECIMAL(15, 2), allowNull: true },
        currency: { type: D.CHAR(3), allowNull: false, defaultValue: 'LKR' },
        status: { type: D.ENUM('draft', 'active', 'inactive', 'archived'), allowNull: false, defaultValue: 'draft' },
        show_on_homepage: { type: D.BOOLEAN, allowNull: false, defaultValue: false },
        revision: { type: D.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
        archived_at: { type: D.DATE, allowNull: true },
        archived_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
        created_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
        updated_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
    }, { tableName: 'combo_offers', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    Model.associate = models => {
        Model.hasMany(models.ComboOfferItem, { foreignKey: 'combo_offer_id', as: 'components', constraints: false });
        Model.hasMany(models.ComboOfferImage, { foreignKey: 'combo_offer_id', as: 'images', constraints: false });
        Model.hasMany(models.ComboStockAllocation, { foreignKey: 'combo_offer_id', as: 'allocations', constraints: false });
    };
    return Model;
};
