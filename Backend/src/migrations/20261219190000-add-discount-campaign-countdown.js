'use strict';

module.exports = {
    async up(queryInterface, Sequelize) {

        await queryInterface.changeColumn(
            'discount_campaigns',
            'start_date',
            {
                type: Sequelize.DATE(3),
                allowNull: false
            }
        );

        await queryInterface.changeColumn(
            'discount_campaigns',
            'end_date',
            {
                type: Sequelize.DATE(3),
                allowNull: false
            }
        );

        const table = 'discount_campaigns';

        await queryInterface.addColumn(
            table,
            'countdown_background_url',
            {
                type: Sequelize.STRING(500),
                allowNull: true,
                defaultValue: null
            }
        );

        await queryInterface.addColumn(
            table,
            'countdown_overlay_opacity',
            {
                type: Sequelize.INTEGER.UNSIGNED,
                allowNull: false,
                defaultValue: 45
            }
        );

        await queryInterface.addColumn(
            table,
            'countdown_featured_slot',
            {
                type: Sequelize.INTEGER.UNSIGNED,
                allowNull: true,
                defaultValue: null
            }
        );

        await queryInterface.addConstraint(table, {
            fields: ['countdown_featured_slot'],
            type: 'unique',
            name: 'uq_discount_campaign_countdown_slot'
        });
    },

    async down(queryInterface) {
        const table = 'discount_campaigns';

        await queryInterface.removeConstraint(
            table,
            'uq_discount_campaign_countdown_slot'
        );

        await queryInterface.removeColumn(
            table,
            'countdown_featured_slot'
        );

        await queryInterface.removeColumn(
            table,
            'countdown_overlay_opacity'
        );

        await queryInterface.removeColumn(
            table,
            'countdown_background_url'
        );
    }
};
