'use strict';

const KEY = 'combo_offers';

module.exports = {
    async up(queryInterface, Sequelize) {
        const db = queryInterface.sequelize;

        await db.transaction(async transaction => {
            const rows = await db.query(
                `SELECT section_key, sort_order
                 FROM homepage_sections
                 ORDER BY sort_order, id
                 FOR UPDATE`,
                {
                    type: Sequelize.QueryTypes.SELECT,
                    transaction,
                }
            );

            if (rows.some(row => row.section_key === KEY)) {
                return;
            }

            const discount = rows.find(
                row => row.section_key === 'discount_products'
            );

            if (!discount) {
                throw new Error(
                    'Discount Products section is missing'
                );
            }

            const position = Number(discount.sort_order) + 1;

            await db.query(
                `UPDATE homepage_sections
                 SET sort_order = sort_order + 1
                 WHERE sort_order >= :position`,
                {
                    replacements: { position },
                    transaction,
                }
            );

            const now = new Date();

            await queryInterface.bulkInsert(
                'homepage_sections',
                [{
                    section_key: KEY,
                    title: 'Combo Offers',
                    is_active: true,
                    sort_order: position,
                    settings: JSON.stringify({}),
                    created_at: now,
                    updated_at: now,
                }],
                { transaction }
            );
        });
    },

    async down(queryInterface, Sequelize) {
        const db = queryInterface.sequelize;

        await db.transaction(async transaction => {
            const rows = await db.query(
                `SELECT section_key, sort_order
                 FROM homepage_sections
                 ORDER BY sort_order, id
                 FOR UPDATE`,
                {
                    type: Sequelize.QueryTypes.SELECT,
                    transaction,
                }
            );

            const combo = rows.find(
                row => row.section_key === KEY
            );

            if (!combo) return;

            await queryInterface.bulkDelete(
                'homepage_sections',
                { section_key: KEY },
                { transaction }
            );

            await db.query(
                `UPDATE homepage_sections
                 SET sort_order = sort_order - 1
                 WHERE sort_order > :position`,
                {
                    replacements: {
                        position: combo.sort_order,
                    },
                    transaction,
                }
            );
        });
    },
};
