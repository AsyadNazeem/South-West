'use strict';

module.exports = {
    async up(queryInterface) {
        await queryInterface.sequelize.query(`
            CREATE TABLE order_stock_reservations (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                order_id BIGINT UNSIGNED NOT NULL,
                stock_id BIGINT UNSIGNED NOT NULL,
                quantity DECIMAL(15,3) NOT NULL,
                status ENUM('reserved','consumed','released')
                    NOT NULL DEFAULT 'reserved',
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                    ON UPDATE CURRENT_TIMESTAMP,
                PRIMARY KEY (id),
                UNIQUE KEY uq_order_stock (order_id, stock_id),
                KEY ix_stock_status (stock_id, status),
                CONSTRAINT fk_reservation_order
                    FOREIGN KEY (order_id) REFERENCES orders(id)
                    ON DELETE RESTRICT,
                CONSTRAINT fk_reservation_stock
                    FOREIGN KEY (stock_id) REFERENCES inventory_stock(id)
                    ON DELETE RESTRICT,
                CHECK (quantity > 0)
            ) ENGINE=InnoDB
        `);
    },

    async down(queryInterface) {
        const [rows] = await queryInterface.sequelize.query(
            'SELECT COUNT(*) AS count FROM order_stock_reservations'
        );

        if (Number(rows[0].count) !== 0) {
            throw new Error('Preserve inventory reservation history');
        }

        await queryInterface.sequelize.query(
            'DROP TABLE order_stock_reservations'
        );
    }
};
