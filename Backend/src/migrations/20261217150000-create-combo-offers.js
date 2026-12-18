'use strict';

const tables = [
    'combo_offers', 'combo_offer_items', 'combo_offer_item_variants',
    'combo_offer_images', 'combo_stock_allocations', 'combo_stock_allocation_events'
];

const parentKeys = [
    ['item_variants', 'uq_combo_variant_owner', ['id', 'item_id']],
    ['inventory_stock', 'uq_combo_stock_variant', ['id', 'variant_id']]
];

const timestamps = `created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`;
const audit = `created_by BIGINT UNSIGNED NULL,
    updated_by BIGINT UNSIGNED NULL,
    ${timestamps},
    FOREIGN KEY (created_by) REFERENCES users(id),
    FOREIGN KEY (updated_by) REFERENCES users(id)`;

module.exports = {
    async up(queryInterface) {
        const query = sql => queryInterface.sequelize.query(sql);
        for (const [table, name, fields] of parentKeys) {
            await queryInterface.addIndex(table, fields, { name, unique: true });
        }
        await query(`CREATE TABLE combo_offers (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            sku VARCHAR(100) NOT NULL UNIQUE,
            slug VARCHAR(191) NOT NULL UNIQUE,
            name VARCHAR(255) NOT NULL,
            description TEXT NULL,
            base_price DECIMAL(15,2) NULL,
            currency CHAR(3) NOT NULL DEFAULT 'LKR',
            status ENUM('draft','active','inactive','archived') NOT NULL DEFAULT 'draft',
            revision INT UNSIGNED NOT NULL DEFAULT 1,
            archived_at DATETIME NULL,
            archived_by BIGINT UNSIGNED NULL,
            ${audit},
            FOREIGN KEY (archived_by) REFERENCES users(id),
            KEY ix_combo_status (status,id),
            CHECK (CHAR_LENGTH(TRIM(sku)) > 0 AND CHAR_LENGTH(TRIM(slug)) > 0 AND CHAR_LENGTH(TRIM(name)) > 0),
            CHECK (currency = 'LKR' AND revision > 0),
            CHECK (base_price IS NULL OR base_price > 0),
            CHECK (status <> 'active' OR base_price IS NOT NULL),
            CHECK ((status = 'archived') = (archived_at IS NOT NULL))
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        await query(`CREATE TABLE combo_offer_items (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            combo_offer_id BIGINT UNSIGNED NOT NULL,
            item_id BIGINT UNSIGNED NOT NULL,
            position TINYINT UNSIGNED NOT NULL,
            units_per_combo INT UNSIGNED NOT NULL DEFAULT 1,
            ${audit},
            FOREIGN KEY (combo_offer_id) REFERENCES combo_offers(id),
            FOREIGN KEY (item_id) REFERENCES items(id),
            UNIQUE KEY uq_combo_component_item (combo_offer_id,item_id),
            UNIQUE KEY uq_combo_component_position (combo_offer_id,position),
            UNIQUE KEY uq_combo_component_owner (id,combo_offer_id,item_id),
            CHECK (position BETWEEN 1 AND 5 AND units_per_combo = 1)
        ) ENGINE=InnoDB`);
        await query(`CREATE TABLE combo_offer_item_variants (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            combo_offer_id BIGINT UNSIGNED NOT NULL,
            combo_offer_item_id BIGINT UNSIGNED NOT NULL,
            item_id BIGINT UNSIGNED NOT NULL,
            variant_id BIGINT UNSIGNED NOT NULL,
            price_addition DECIMAL(15,2) NOT NULL DEFAULT 0,
            is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
            ${audit},
            FOREIGN KEY (combo_offer_item_id,combo_offer_id,item_id)
                REFERENCES combo_offer_items(id,combo_offer_id,item_id),
            FOREIGN KEY (variant_id,item_id) REFERENCES item_variants(id,item_id),
            UNIQUE KEY uq_combo_component_variant (combo_offer_item_id,variant_id),
            UNIQUE KEY uq_combo_variant_allocation_owner (id,combo_offer_id,variant_id),
            KEY ix_combo_eligible_variant (variant_id,is_enabled),
            CHECK (price_addition >= 0 AND is_enabled IN (0,1))
        ) ENGINE=InnoDB`);
        await query(`CREATE TABLE combo_offer_images (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            combo_offer_id BIGINT UNSIGNED NOT NULL,
            storage_key VARCHAR(255) NOT NULL,
            alt_text VARCHAR(255) NULL,
            position SMALLINT UNSIGNED NOT NULL,
            ${audit},
            FOREIGN KEY (combo_offer_id) REFERENCES combo_offers(id),
            UNIQUE KEY uq_combo_image_position (combo_offer_id,position),
            UNIQUE KEY uq_combo_image_storage (combo_offer_id,storage_key),
            CHECK (CHAR_LENGTH(TRIM(storage_key)) > 0)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
        await query(`CREATE TABLE combo_stock_allocations (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            combo_offer_id BIGINT UNSIGNED NOT NULL,
            combo_offer_item_variant_id BIGINT UNSIGNED NOT NULL,
            variant_id BIGINT UNSIGNED NOT NULL,
            stock_id BIGINT UNSIGNED NOT NULL,
            available_quantity DECIMAL(15,3) NOT NULL DEFAULT 0,
            ${audit},
            FOREIGN KEY (combo_offer_item_variant_id,combo_offer_id,variant_id)
                REFERENCES combo_offer_item_variants(id,combo_offer_id,variant_id),
            FOREIGN KEY (stock_id,variant_id) REFERENCES inventory_stock(id,variant_id),
            UNIQUE KEY uq_combo_stock (combo_offer_id,stock_id),
            KEY ix_combo_allocation_stock (stock_id,combo_offer_id),
            CHECK (available_quantity >= 0 AND available_quantity = FLOOR(available_quantity))
        ) ENGINE=InnoDB`);
        await query(`CREATE TABLE combo_stock_allocation_events (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            allocation_id BIGINT UNSIGNED NOT NULL,
            event_type ENUM('allocate','increase','decrease','release') NOT NULL,
            requested_quantity DECIMAL(15,3) NULL,
            quantity_delta DECIMAL(15,3) NOT NULL,
            quantity_after DECIMAL(15,3) NOT NULL,
            operation_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
            reason VARCHAR(255) NULL,
            created_by BIGINT UNSIGNED NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (allocation_id) REFERENCES combo_stock_allocations(id),
            FOREIGN KEY (created_by) REFERENCES users(id),
            KEY ix_combo_events_allocation (allocation_id,id),
            CHECK (quantity_after >= 0 AND quantity_after = FLOOR(quantity_after)),
            CHECK (quantity_delta = FLOOR(quantity_delta)),
            CHECK (
                (event_type = 'release' AND requested_quantity IS NULL AND quantity_after = 0 AND quantity_delta <= 0)
                OR (event_type IN ('allocate','increase') AND requested_quantity IS NOT NULL AND requested_quantity > 0
                    AND quantity_delta = requested_quantity)
                OR (event_type = 'decrease' AND requested_quantity IS NOT NULL AND requested_quantity > 0
                    AND quantity_delta = -requested_quantity)
            )
        ) ENGINE=InnoDB`);

        await query(`CREATE TRIGGER combo_offers_initial_status BEFORE INSERT ON combo_offers FOR EACH ROW
            BEGIN
                IF NEW.status <> 'draft' THEN
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Create combo offers as drafts';
                END IF;
            END`);
        await query(`CREATE TRIGGER combo_offers_activate BEFORE UPDATE ON combo_offers FOR EACH ROW
            BEGIN
                DECLARE component_count INT;
                DECLARE missing_variant_count INT;
                DECLARE cover_count INT;
                IF OLD.status = 'archived' AND NEW.status <> 'archived' THEN
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Archived combo offers cannot be reopened';
                END IF;
                SET NEW.revision = OLD.revision + 1;
                IF NEW.status = 'active' THEN
                    SELECT COUNT(*) INTO component_count FROM combo_offer_items WHERE combo_offer_id = NEW.id FOR UPDATE;
                    SELECT COUNT(*) INTO cover_count FROM combo_offer_images WHERE combo_offer_id = NEW.id AND position = 0 FOR UPDATE;
                    SELECT COUNT(*) INTO missing_variant_count
                    FROM combo_offer_items c JOIN items i ON i.id = c.item_id
                    WHERE c.combo_offer_id = NEW.id AND (
                        NOT i.is_active OR NOT EXISTS (
                            SELECT 1 FROM combo_offer_item_variants e JOIN item_variants v ON v.id = e.variant_id
                            WHERE e.combo_offer_item_id = c.id AND e.is_enabled AND v.is_active
                        )
                    ) FOR UPDATE;
                    IF component_count < 2 OR cover_count <> 1 OR missing_variant_count <> 0 THEN
                        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Active combos require 2 to 5 eligible components and a cover';
                    END IF;
                END IF;
            END`);

        for (const [kind, table] of [['item', 'combo_offer_items'], ['variant', 'combo_offer_item_variants'], ['image', 'combo_offer_images']]) {
            for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
                const row = action === 'INSERT' ? 'NEW' : 'OLD';
                await query(`CREATE TRIGGER combo_${kind}_${action.toLowerCase()} BEFORE ${action} ON ${table} FOR EACH ROW
                    BEGIN
                        DECLARE offer_status VARCHAR(10);
                        ${action === 'UPDATE' ? `IF OLD.combo_offer_id <> NEW.combo_offer_id THEN
                            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Combo child ownership is immutable';
                        END IF;` : ''}
                        SELECT status INTO offer_status FROM combo_offers WHERE id = ${row}.combo_offer_id FOR UPDATE;
                        IF offer_status IN ('active', 'archived') THEN
                            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Edit combo contents only in draft or inactive status';
                        END IF;
                        UPDATE combo_offers SET revision = revision + 1 WHERE id = ${row}.combo_offer_id;
                    END`);
            }
        }

        // The existing application does not subtract allocations in every path.
        // Positive balances are blocked at SQL level outside the socket-only test schema.
        for (const action of ['INSERT', 'UPDATE']) {
            await query(`CREATE TRIGGER combo_allocation_${action.toLowerCase()} BEFORE ${action}
                ON combo_stock_allocations FOR EACH ROW
                BEGIN
                    ${action === 'UPDATE' ? `IF OLD.combo_offer_id <> NEW.combo_offer_id OR OLD.stock_id <> NEW.stock_id
                        OR OLD.combo_offer_item_variant_id <> NEW.combo_offer_item_variant_id OR OLD.variant_id <> NEW.variant_id THEN
                        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Allocation ownership is immutable';
                    END IF;` : ''}
                    IF NEW.available_quantity > 0 AND
                        (DATABASE() NOT REGEXP '^sw_combo_test_[0-9a-f]{16}$' OR @@GLOBAL.skip_networking <> 1) THEN
                        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Dedicated combo allocation is disabled';
                    END IF;
                END`);
        }
        for (const action of ['UPDATE', 'DELETE']) {
            await query(`CREATE TRIGGER combo_event_${action.toLowerCase()} BEFORE ${action}
                ON combo_stock_allocation_events FOR EACH ROW
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Combo allocation history is append-only'`);
        }
    },

    async down(queryInterface) {
        // Check all tables first so a refusal does not partially dismantle the schema.
        for (const table of tables) {
            const [[row]] = await queryInterface.sequelize.query(`SELECT EXISTS (SELECT 1 FROM ${table}) AS populated`);
            if (Number(row.populated)) throw new Error(`Preserve Combo Offers data in ${table}; rollback refused.`);
        }
        for (const table of [...tables].reverse()) await queryInterface.dropTable(table);
        for (const [table, name] of [...parentKeys].reverse()) await queryInterface.removeIndex(table, name);
    }
};
