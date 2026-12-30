'use strict';

module.exports = (sequelize, D) => {
    const model = sequelize.define('ComboCartLine', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        cart_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        combo_offer_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        revision: { type: D.INTEGER.UNSIGNED, allowNull: false },
        configuration_key: { type: D.CHAR(64), allowNull: false },
        quantity: { type: D.INTEGER.UNSIGNED, allowNull: false },
        snapshot: { type: D.JSON, allowNull: false }
    }, { tableName: 'cart_combo_lines', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
    model.associate = models => {
        model.hasMany(models.ComboCartLineSelection, { as: 'selections', foreignKey: 'line_id' });
    };
    return model;
};
