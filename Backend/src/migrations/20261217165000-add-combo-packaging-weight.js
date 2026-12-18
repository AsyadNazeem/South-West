'use strict';
const { DataTypes: D } = require('sequelize');

module.exports = {
    async up(qi) {
        await qi.addColumn('combo_offers', 'packaging_weight', { type: D.DECIMAL(10, 3).UNSIGNED, allowNull: false, defaultValue: 0 });
        await qi.addColumn('combo_offers', 'packaging_weight_unit', { type: D.ENUM('kg', 'g'), allowNull: false, defaultValue: 'kg' });
    },
    async down(qi) {
        await qi.removeColumn('combo_offers', 'packaging_weight_unit');
        await qi.removeColumn('combo_offers', 'packaging_weight');
    }
};
