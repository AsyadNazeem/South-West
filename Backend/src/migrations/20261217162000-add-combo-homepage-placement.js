'use strict';

const { DataTypes } = require('sequelize');

module.exports = {
    async up(queryInterface) {
        await queryInterface.addColumn('combo_offers', 'show_on_homepage', {
            type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false
        });
    },
    async down(queryInterface) {
        await queryInterface.removeColumn('combo_offers', 'show_on_homepage');
    }
};
