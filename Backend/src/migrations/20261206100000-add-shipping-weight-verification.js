'use strict';

module.exports = {
    async up(queryInterface, Sequelize) {
        const columns =
            await queryInterface.describeTable('items');

        if (!columns.shipping_weight_verified) {
            await queryInterface.addColumn(
                'items',
                'shipping_weight_verified',
                {
                    type: Sequelize.BOOLEAN,
                    allowNull: false,
                    defaultValue: false
                }
            );
        }
    },

    async down(queryInterface) {
        const columns =
            await queryInterface.describeTable('items');

        if (columns.shipping_weight_verified) {
            await queryInterface.removeColumn(
                'items',
                'shipping_weight_verified'
            );
        }
    }
};
