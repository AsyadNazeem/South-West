'use strict';

module.exports = (sequelize, D) => sequelize.define('ComboOrderLine', {
    id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
    order_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
    combo_reference: { type: D.BIGINT.UNSIGNED, allowNull: false },
    configuration_key: { type: D.CHAR(64), allowNull: false },
    revision: { type: D.INTEGER.UNSIGNED, allowNull: false },
    quantity: { type: D.INTEGER.UNSIGNED, allowNull: false },
    snapshot: { type: D.JSON, allowNull: false }
}, { tableName: 'order_combo_lines', createdAt: 'created_at', updatedAt: false });
