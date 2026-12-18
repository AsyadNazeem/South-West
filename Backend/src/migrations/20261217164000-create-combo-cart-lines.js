'use strict';

module.exports = {
    async up(qi) {
        await qi.sequelize.query(`CREATE TABLE cart_combo_lines (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            cart_id BIGINT UNSIGNED NOT NULL,
            combo_offer_id BIGINT UNSIGNED NOT NULL,
            revision INT UNSIGNED NOT NULL,
            configuration_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            quantity INT UNSIGNED NOT NULL,
            snapshot JSON NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_cart_combo_configuration (cart_id, configuration_key),
            FOREIGN KEY (cart_id) REFERENCES carts(id) ON DELETE CASCADE,
            FOREIGN KEY (combo_offer_id) REFERENCES combo_offers(id),
            CHECK (quantity BETWEEN 1 AND 999 AND revision > 0)
        ) ENGINE=InnoDB`);
        await qi.sequelize.query(`CREATE TABLE cart_combo_line_selections (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            line_id BIGINT UNSIGNED NOT NULL,
            component_id BIGINT UNSIGNED NOT NULL,
            variant_id BIGINT UNSIGNED NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_cart_combo_selection (line_id, component_id),
            FOREIGN KEY (line_id) REFERENCES cart_combo_lines(id) ON DELETE CASCADE
        ) ENGINE=InnoDB`);
    },
    async down(qi) {
        const [[{ occupied }]] = await qi.sequelize.query('SELECT EXISTS (SELECT 1 FROM cart_combo_lines) AS occupied');
        if (Number(occupied)) throw new Error('Preserve existing combo cart lines before rolling back this migration.');
        await qi.dropTable('cart_combo_line_selections');
        await qi.dropTable('cart_combo_lines');
    }
};
