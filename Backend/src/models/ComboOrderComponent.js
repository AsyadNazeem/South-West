'use strict';

module.exports = (sequelize, D) => sequelize.define('ComboOrderComponent', {
    id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
    order_combo_line_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
    order_item_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
    component_reference: { type: D.BIGINT.UNSIGNED, allowNull: false },
    snapshot: { type: D.JSON, allowNull: false }
}, { tableName: 'order_combo_components', timestamps: false });
