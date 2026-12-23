'use strict';

module.exports = {
    async up(q) {
        await module.exports.down(q);

        try {
        await q.sequelize.query(`
            CREATE TRIGGER sw_variant_image_invalidate_variant
            AFTER UPDATE ON item_variants
            FOR EACH ROW
            BEGIN
                IF NOT (OLD.variant_name <=> NEW.variant_name)
                    OR NOT (OLD.attributes <=> NEW.attributes)
                    OR NOT (OLD.item_id <=> NEW.item_id)
                    OR NOT (OLD.is_active <=> NEW.is_active)
                THEN
                    DELETE FROM item_variant_image_assignments
                    WHERE variant_id = NEW.id;
                END IF;
            END
        `);

        await q.sequelize.query(`
            CREATE TRIGGER sw_variant_image_invalidate_image
            AFTER UPDATE ON item_images
            FOR EACH ROW
            BEGIN
                IF NOT (OLD.file_path <=> NEW.file_path)
                    OR NOT (OLD.file_name <=> NEW.file_name)
                    OR NOT (OLD.item_id <=> NEW.item_id)
                    OR NOT (OLD.is_active <=> NEW.is_active)
                THEN
                    DELETE FROM item_variant_image_assignments
                    WHERE image_id = NEW.id;
                END IF;
            END
        `);

        await q.sequelize.query(`
            CREATE TRIGGER sw_variant_image_invalidate_color_insert
            AFTER INSERT ON item_variant_colors
            FOR EACH ROW
            DELETE FROM item_variant_image_assignments
            WHERE variant_id = NEW.variant_id
        `);

        await q.sequelize.query(`
            CREATE TRIGGER sw_variant_image_invalidate_color_delete
            AFTER DELETE ON item_variant_colors
            FOR EACH ROW
            DELETE FROM item_variant_image_assignments
            WHERE variant_id = OLD.variant_id
        `);

        await q.sequelize.query(`
            CREATE TRIGGER sw_variant_image_invalidate_color_update
            AFTER UPDATE ON item_variant_colors
            FOR EACH ROW
            DELETE FROM item_variant_image_assignments
            WHERE variant_id IN (OLD.variant_id, NEW.variant_id)
        `);
        await q.sequelize.query(`
            CREATE TRIGGER sw_variant_image_invalidate_shared_color
            AFTER UPDATE ON item_colors
            FOR EACH ROW
            BEGIN
                IF NOT (OLD.color_name <=> NEW.color_name)
                    OR NOT (OLD.hex_code <=> NEW.hex_code)
                    OR NOT (OLD.item_id <=> NEW.item_id)
                THEN
                    DELETE a
                    FROM item_variant_image_assignments a
                    INNER JOIN item_variant_colors vc
                        ON vc.variant_id = a.variant_id
                    WHERE vc.color_id = NEW.id;
                END IF;
            END
        `);

        await q.sequelize.query(`
            CREATE TRIGGER sw_variant_image_invalidate_color_removal
            BEFORE DELETE ON item_colors
            FOR EACH ROW
            DELETE a
            FROM item_variant_image_assignments a
            INNER JOIN item_variant_colors vc
                ON vc.variant_id = a.variant_id
            WHERE vc.color_id = OLD.id
        `);

        } catch (error) {
            await module.exports.down(q);
            throw error;
        }
    },

    async down(q) {
        for (const name of [
            'sw_variant_image_invalidate_color_removal',
            'sw_variant_image_invalidate_shared_color',
            'sw_variant_image_invalidate_color_update',
            'sw_variant_image_invalidate_color_delete',
            'sw_variant_image_invalidate_color_insert',
            'sw_variant_image_invalidate_image',
            'sw_variant_image_invalidate_variant'
        ]) {
            await q.sequelize.query(
                'DROP TRIGGER IF EXISTS ' + name
            );
        }
    }
};
