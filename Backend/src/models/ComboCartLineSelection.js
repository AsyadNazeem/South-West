'use strict';

module.exports = (sequelize, D) => sequelize.define('ComboCartLineSelection', {
    id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
    line_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
    component_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
    variant_id: { type: D.BIGINT.UNSIGNED, allowNull: false }
}, { tableName: 'cart_combo_line_selections', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
