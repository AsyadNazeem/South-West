'use strict';

const draftPermissions = [
    'combo_offers.view',
    'combo_offers.create',
    'combo_offers.update'
];

module.exports = {
    async up(queryInterface) {
        await queryInterface.sequelize.transaction(async transaction => {
            const [roles] = await queryInterface.sequelize.query(
                "SELECT id, name FROM roles WHERE name = 'Admin' FOR UPDATE",
                { transaction }
            );
            if (roles.length !== 1 || roles[0].name !== 'Admin') {
                throw new Error('Expected exactly one protected Admin role');
            }

            const [permissions] = await queryInterface.sequelize.query(
                'SELECT id, name FROM permissions WHERE name IN (:names)',
                { replacements: { names: draftPermissions }, transaction }
            );
            if (permissions.length !== draftPermissions.length ||
                draftPermissions.some(name => !permissions.some(permission => permission.name === name))) {
                throw new Error('Combo Offers draft permission definitions are missing');
            }

            const roleId = roles[0].id;
            const [existing] = await queryInterface.sequelize.query(
                'SELECT permission_id FROM role_permissions WHERE role_id = :roleId AND permission_id IN (:ids)',
                { replacements: { roleId, ids: permissions.map(permission => permission.id) }, transaction }
            );
            const assigned = new Set(existing.map(row => String(row.permission_id)));
            const now = new Date();
            const grants = permissions.filter(permission => !assigned.has(String(permission.id))).map(permission => ({
                role_id: roleId,
                permission_id: permission.id,
                created_at: now,
                updated_at: now
            }));

            if (grants.length) await queryInterface.bulkInsert('role_permissions', grants, { transaction });
        });
    },

    async down() {
        throw new Error('Protected Admin grants require an explicitly reviewed permission change to revoke');
    }
};
