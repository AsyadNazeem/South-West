'use strict';

module.exports = (sequelize, D) => {
    const Model = sequelize.define('ComboOfferItem', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        combo_offer_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        item_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        position: { type: D.TINYINT.UNSIGNED, allowNull: true },
        units_per_combo: { type: D.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
        created_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
        updated_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
    }, { tableName: 'combo_offer_items', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    Model.associate = models => {
        Model.belongsTo(models.ComboOffer, { foreignKey: 'combo_offer_id', as: 'offer', constraints: false });
        Model.belongsTo(models.Item, { foreignKey: 'item_id', as: 'item', constraints: false });
        Model.hasMany(models.ComboOfferItemVariant, { foreignKey: 'combo_offer_item_id', as: 'eligibleVariants', constraints: false });
    };
    return Model;
};
