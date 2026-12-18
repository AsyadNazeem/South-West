'use strict';

const definitions = require('../config/comboOfferPermissions');
const names = definitions.map(({ name }) => name);

module.exports = {
    async up(queryInterface) {
        await queryInterface.sequelize.transaction(async transaction => {
            for (const definition of definitions) {
                await queryInterface.sequelize.query(
                    `INSERT INTO permissions (name, module, description, created_at, updated_at)
                     VALUES (:name, :module, :description, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                     ON DUPLICATE KEY UPDATE name = name`,
                    { replacements: definition, transaction }
                );
            }
        });
    },

    async down(queryInterface) {
        await queryInterface.sequelize.transaction(async transaction => {
            const [[row]] = await queryInterface.sequelize.query(
                `SELECT COUNT(*) AS assigned FROM role_permissions r JOIN permissions p ON p.id = r.permission_id
                 WHERE p.name IN (:names)`, { replacements: { names }, transaction }
            );
            if (Number(row.assigned)) throw new Error('Remove explicit Combo Offers grants before rollback.');
            await queryInterface.bulkDelete('permissions', { name: names }, { transaction });
        });
    }
};
