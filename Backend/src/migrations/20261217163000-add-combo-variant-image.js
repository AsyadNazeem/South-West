'use strict';

const { DataTypes } = require('sequelize');

module.exports = {
    up(queryInterface) {
        return queryInterface.addColumn('combo_offer_item_variants', 'image_id', {
            type: DataTypes.BIGINT.UNSIGNED, allowNull: true,
            references: { model: 'item_images', key: 'id' }, onDelete: 'SET NULL'
        });
    },
    async down(queryInterface) {
        const constraints = await queryInterface.getForeignKeyReferencesForTable('combo_offer_item_variants');
        for (const { columnName, constraintName } of constraints) {
            if (columnName === 'image_id') await queryInterface.removeConstraint('combo_offer_item_variants', constraintName);
        }
        await queryInterface.removeColumn('combo_offer_item_variants', 'image_id');
    }
};
