'use strict';

module.exports = {
    async up(queryInterface, Sequelize) {
        await queryInterface.addColumn('item_videos', 'storage_driver', {
            type: Sequelize.STRING(20),
            allowNull: false,
            defaultValue: 'local',
        });
    },

    async down(queryInterface) {
        await queryInterface.removeColumn('item_videos', 'storage_driver');
    },
};
