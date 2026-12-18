'use strict';

module.exports = {
    async up(qi) {
        await qi.sequelize.query(`CREATE TABLE combo_card_reservation_components (
            order_item_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
            order_id BIGINT UNSIGNED NOT NULL,
            order_combo_line_id BIGINT UNSIGNED NOT NULL,
            reservation_id BIGINT UNSIGNED NOT NULL,
            allocation_id BIGINT UNSIGNED NOT NULL,
            stock_id BIGINT UNSIGNED NOT NULL,
            location_id BIGINT UNSIGNED NOT NULL,
            item_id BIGINT UNSIGNED NOT NULL,
            variant_id BIGINT UNSIGNED NOT NULL,
            quantity DECIMAL(15,3) NOT NULL,
            status ENUM('reserved','consumed','released') NOT NULL DEFAULT 'reserved',
            conversion_number INT UNSIGNED NOT NULL DEFAULT 1,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            FOREIGN KEY (order_item_id) REFERENCES order_items(id),
            FOREIGN KEY (order_id) REFERENCES orders(id),
            FOREIGN KEY (order_combo_line_id) REFERENCES order_combo_lines(id),
            FOREIGN KEY (reservation_id) REFERENCES order_stock_reservations(id),
            FOREIGN KEY (allocation_id) REFERENCES combo_stock_allocations(id),
            FOREIGN KEY (stock_id,variant_id) REFERENCES inventory_stock(id,variant_id),
            FOREIGN KEY (location_id) REFERENCES inventory_locations(id),
            FOREIGN KEY (item_id) REFERENCES items(id),
            CHECK (quantity > 0 AND quantity = FLOOR(quantity) AND conversion_number > 0)
        ) ENGINE=InnoDB`);
    },
    async down(qi) {
        const [[{ occupied }]] = await qi.sequelize.query(
            'SELECT EXISTS (SELECT 1 FROM combo_card_reservation_components) AS occupied'
        );
        if (Number(occupied)) throw new Error('Preserve combo card reservation history.');
        await qi.dropTable('combo_card_reservation_components');
    }
};
