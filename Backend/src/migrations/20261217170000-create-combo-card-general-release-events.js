'use strict';

module.exports = {
    async up(qi) {
        await qi.sequelize.query(`CREATE TABLE combo_card_general_release_events (
            order_item_id BIGINT UNSIGNED NOT NULL,
            conversion_number INT UNSIGNED NOT NULL,
            allocation_id BIGINT UNSIGNED NOT NULL,
            quantity DECIMAL(15,3) NOT NULL,
            dedicated_quantity_after DECIMAL(15,3) NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (order_item_id, conversion_number),
            FOREIGN KEY (order_item_id) REFERENCES combo_card_reservation_components(order_item_id),
            FOREIGN KEY (allocation_id) REFERENCES combo_stock_allocations(id),
            CHECK (quantity > 0 AND dedicated_quantity_after >= 0)
        ) ENGINE=InnoDB`);
        for (const action of ['UPDATE', 'DELETE']) {
            await qi.sequelize.query(`CREATE TRIGGER combo_card_general_release_${action.toLowerCase()}
                BEFORE ${action} ON combo_card_general_release_events FOR EACH ROW
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Combo card release history is append-only'`);
        }
    },
    async down(qi) {
        const [[{ occupied }]] = await qi.sequelize.query(
            'SELECT EXISTS (SELECT 1 FROM combo_card_general_release_events) AS occupied'
        );
        if (Number(occupied)) throw new Error('Preserve combo card general release history.');
        await qi.dropTable('combo_card_general_release_events');
    }
};
