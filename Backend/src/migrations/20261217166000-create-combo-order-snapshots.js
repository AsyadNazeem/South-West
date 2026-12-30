'use strict';

module.exports = {
    async up(qi) {
        const sql = statement => qi.sequelize.query(statement);
        await sql(`CREATE TABLE order_combo_lines (
            id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            order_id BIGINT UNSIGNED NOT NULL,
            combo_reference BIGINT UNSIGNED NOT NULL,
            configuration_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            revision INT UNSIGNED NOT NULL,
            quantity INT UNSIGNED NOT NULL,
            snapshot JSON NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uq_order_combo_configuration (order_id,configuration_key),
            FOREIGN KEY (order_id) REFERENCES orders(id),
            CHECK (quantity > 0 AND revision > 0)
        ) ENGINE=InnoDB`);
        await sql(`ALTER TABLE order_items ADD COLUMN order_combo_line_id BIGINT UNSIGNED NULL,
            ADD CONSTRAINT fk_order_item_combo_line FOREIGN KEY (order_combo_line_id) REFERENCES order_combo_lines(id)`);
        await sql(`CREATE TABLE order_combo_components (
            id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            order_combo_line_id BIGINT UNSIGNED NOT NULL,
            order_item_id BIGINT UNSIGNED NOT NULL UNIQUE,
            component_reference BIGINT UNSIGNED NOT NULL,
            snapshot JSON NOT NULL,
            UNIQUE KEY uq_order_combo_component (order_combo_line_id,component_reference),
            FOREIGN KEY (order_combo_line_id) REFERENCES order_combo_lines(id),
            FOREIGN KEY (order_item_id) REFERENCES order_items(id)
        ) ENGINE=InnoDB`);
        for (const table of ['order_combo_lines', 'order_combo_components']) {
            for (const action of ['UPDATE', 'DELETE']) {
                await sql(`CREATE TRIGGER ${table}_immutable_${action.toLowerCase()} BEFORE ${action} ON ${table}
                    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Combo order snapshots are immutable'`);
            }
        }
    },
    async down(qi) {
        const [[{ occupied }]] = await qi.sequelize.query('SELECT EXISTS (SELECT 1 FROM order_combo_lines) AS occupied');
        if (Number(occupied)) throw new Error('Preserve existing combo order snapshots.');
        await qi.removeConstraint('order_items', 'fk_order_item_combo_line');
        await qi.removeColumn('order_items', 'order_combo_line_id');
        await qi.dropTable('order_combo_components');
        await qi.dropTable('order_combo_lines');
    }
};
