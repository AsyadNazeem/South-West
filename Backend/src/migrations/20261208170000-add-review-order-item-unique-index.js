'use strict';

module.exports = {
    async up(queryInterface) {
        const [duplicates] = await queryInterface.sequelize.query(`
            SELECT item_id, order_id, COUNT(*) AS total
            FROM product_reviews
            WHERE order_id IS NOT NULL
            GROUP BY item_id, order_id
            HAVING COUNT(*) > 1
            LIMIT 1
        `);

        if (duplicates.length > 0) {
            throw new Error(
                'Duplicate order product reviews exist. Migration stopped.'
            );
        }

        await queryInterface.addIndex(
            'product_reviews',
            ['item_id', 'order_id'],
            {
                unique: true,
                name: 'product_reviews_item_order_unique'
            }
        );
    },

    async down(queryInterface) {
        await queryInterface.removeIndex(
            'product_reviews',
            'product_reviews_item_order_unique'
        );
    }
};
