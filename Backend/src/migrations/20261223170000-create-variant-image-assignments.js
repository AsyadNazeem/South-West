'use strict';

module.exports = {
    async up(q) {
        await q.sequelize.query(`
            CREATE TABLE IF NOT EXISTS item_variant_image_assignments (
                variant_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
                image_id BIGINT UNSIGNED NOT NULL,
                verified_by BIGINT UNSIGNED NOT NULL,
                verified_at DATETIME NOT NULL,
                INDEX idx_variant_assignment_image (image_id),
                FOREIGN KEY (variant_id)
                    REFERENCES item_variants(id)
                    ON DELETE CASCADE,
                FOREIGN KEY (image_id)
                    REFERENCES item_images(id)
                    ON DELETE CASCADE
            ) ENGINE=InnoDB
        `);
    },

    async down(q) {
        await q.dropTable('item_variant_image_assignments');
    }
};
