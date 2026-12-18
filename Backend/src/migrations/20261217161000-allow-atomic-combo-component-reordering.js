'use strict';

module.exports = {
    async up(queryInterface) {
        const query = (sql, replacements) => queryInterface.sequelize.query(sql, { replacements });
        // MySQL checks unique positions immediately. Authoring temporarily
        // clears slots inside the locked transaction, so the five-component
        // cap must remain enforceable independently of position uniqueness.
        await query(`ALTER TABLE combo_offers ADD COLUMN component_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
            ADD CONSTRAINT chk_combo_component_count CHECK (component_count <= 5)`);
        const [counts] = await query('SELECT combo_offer_id AS id, COUNT(*) AS count FROM combo_offer_items GROUP BY combo_offer_id');
        for (const count of counts) {
            await query('UPDATE combo_offers SET component_count = :count WHERE id = :id', count);
        }
        await query(`CREATE TRIGGER combo_item_max_count BEFORE INSERT ON combo_offer_items FOR EACH ROW
            FOLLOWS combo_item_insert
            BEGIN
                DECLARE components INT;
                SELECT component_count INTO components FROM combo_offers WHERE id = NEW.combo_offer_id FOR UPDATE;
                IF components >= 5 OR NEW.position IS NULL THEN
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A combo requires a valid slot and supports up to five components';
                END IF;
                UPDATE combo_offers SET component_count = component_count + 1 WHERE id = NEW.combo_offer_id;
            END`);
        await query(`CREATE TRIGGER combo_item_count_delete BEFORE DELETE ON combo_offer_items FOR EACH ROW
            FOLLOWS combo_item_delete
            UPDATE combo_offers SET component_count = component_count - 1 WHERE id = OLD.combo_offer_id`);
        await query(`CREATE TRIGGER combo_offers_validate_positions BEFORE UPDATE ON combo_offers FOR EACH ROW
            FOLLOWS combo_offers_activate
            BEGIN
                IF NEW.status = 'active' AND EXISTS (
                    SELECT 1 FROM combo_offer_items WHERE combo_offer_id = NEW.id AND position IS NULL
                ) THEN
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An active combo requires ordered components';
                END IF;
            END`);
        await query('ALTER TABLE combo_offer_items MODIFY position TINYINT UNSIGNED NULL');
    },

    async down(queryInterface) {
        const query = sql => queryInterface.sequelize.query(sql);
        const [[row]] = await query('SELECT COUNT(*) AS unordered FROM combo_offer_items WHERE position IS NULL');
        if (Number(row.unordered)) throw new Error('Restore combo component positions before rollback.');
        await query('ALTER TABLE combo_offer_items MODIFY position TINYINT UNSIGNED NOT NULL');
        await query('DROP TRIGGER combo_offers_validate_positions');
        await query('DROP TRIGGER combo_item_count_delete');
        await query('DROP TRIGGER combo_item_max_count');
        await query('ALTER TABLE combo_offers DROP CHECK chk_combo_component_count, DROP COLUMN component_count');
    }
};
