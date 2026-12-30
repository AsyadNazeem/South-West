'use strict';

module.exports = {
    async up(queryInterface, Sequelize) {
        await queryInterface.createTable(
            'review_email_opt_outs',
            {
                id: {
                    type: Sequelize.BIGINT.UNSIGNED,
                    primaryKey: true,
                    autoIncrement: true,
                    allowNull: false
                },
                email_hash: {
                    type: Sequelize.CHAR(64),
                    allowNull: false,
                    unique: true
                },
                opted_out_at: {
                    type: Sequelize.DATE,
                    allowNull: false
                },
                created_at: {
                    type: Sequelize.DATE,
                    allowNull: false
                },
                updated_at: {
                    type: Sequelize.DATE,
                    allowNull: false
                }
            }
        );
    },

    async down(queryInterface) {
        await queryInterface.dropTable(
            'review_email_opt_outs'
        );
    }
};
