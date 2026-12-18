'use strict';

module.exports = {
    async up(qi) {
        const sql = statement => qi.sequelize.query(statement);
        const [[{ blocked }]] = await sql(`SELECT
            EXISTS (SELECT 1 FROM combo_stock_allocations WHERE available_quantity <> 0)
            OR EXISTS (SELECT 1 FROM combo_card_reservation_components WHERE status = 'reserved')
            OR EXISTS (SELECT 1 FROM order_combo_lines) AS blocked`);
        if (Number(blocked)) throw new Error('Review legacy combo inventory ownership before cutover');

        await sql(`CREATE TABLE combo_inventory (
            combo_offer_id BIGINT UNSIGNED PRIMARY KEY,
            quantity_on_hand INT UNSIGNED NOT NULL DEFAULT 0,
            quantity_reserved INT UNSIGNED NOT NULL DEFAULT 0,
            FOREIGN KEY (combo_offer_id) REFERENCES combo_offers(id),
            CHECK (quantity_reserved <= quantity_on_hand)
        ) ENGINE=InnoDB`);
        await sql('INSERT INTO combo_inventory (combo_offer_id) SELECT id FROM combo_offers');
        await sql(`CREATE TABLE combo_inventory_reservations (
            order_id BIGINT UNSIGNED NOT NULL,
            combo_offer_id BIGINT UNSIGNED NOT NULL,
            quantity INT UNSIGNED NOT NULL,
            status ENUM('reserved','released','consumed') NOT NULL,
            cycle INT UNSIGNED NOT NULL DEFAULT 1,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (order_id, combo_offer_id),
            FOREIGN KEY (order_id) REFERENCES orders(id),
            FOREIGN KEY (combo_offer_id) REFERENCES combo_inventory(combo_offer_id),
            CHECK (quantity > 0 AND cycle > 0)
        ) ENGINE=InnoDB`);
        await sql(`CREATE TABLE combo_inventory_movements (
            id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            combo_offer_id BIGINT UNSIGNED NOT NULL,
            operation ENUM('initial','add','remove','set','reserve','release','sale','replacement') NOT NULL,
            operation_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            request_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            previous_on_hand INT UNSIGNED NOT NULL,
            resulting_on_hand INT UNSIGNED NOT NULL,
            on_hand_change BIGINT NOT NULL,
            previous_reserved INT UNSIGNED NOT NULL,
            resulting_reserved INT UNSIGNED NOT NULL,
            reserved_change BIGINT NOT NULL,
            order_id BIGINT UNSIGNED NULL,
            payment_id BIGINT UNSIGNED NULL,
            actor_id BIGINT UNSIGNED NULL,
            reason VARCHAR(255) NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uq_combo_inventory_operation (combo_offer_id, operation_key),
            KEY ix_combo_inventory_history (combo_offer_id, id),
            FOREIGN KEY (combo_offer_id) REFERENCES combo_inventory(combo_offer_id),
            FOREIGN KEY (order_id) REFERENCES orders(id),
            FOREIGN KEY (payment_id) REFERENCES payments(id),
            FOREIGN KEY (actor_id) REFERENCES users(id),
            CHECK (previous_reserved <= previous_on_hand AND resulting_reserved <= resulting_on_hand)
        ) ENGINE=InnoDB`);
        await sql(`INSERT INTO combo_inventory_movements
            (combo_offer_id, operation, operation_key, request_hash, previous_on_hand, resulting_on_hand,
             on_hand_change, previous_reserved, resulting_reserved, reserved_change, reason)
            SELECT combo_offer_id, 'initial', 'initial', SHA2('initial',256), 0,0,0,0,0,0,'Independent inventory initialized'
            FROM combo_inventory`);
        await sql(`CREATE TABLE combo_direct_checkout_sessions (
            token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
            customer_id BIGINT UNSIGNED NOT NULL,
            configuration JSON NOT NULL,
            expires_at DATETIME NOT NULL,
            consumed_at DATETIME NULL,
            KEY ix_combo_direct_expiry (expires_at),
            FOREIGN KEY (customer_id) REFERENCES customers(id)
        ) ENGINE=InnoDB`);
        for (const action of ['UPDATE', 'DELETE']) {
            await sql(`CREATE TRIGGER combo_inventory_history_${action.toLowerCase()}
                BEFORE ${action} ON combo_inventory_movements FOR EACH ROW
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Combo inventory history is append-only'`);
        }
        for (const action of ['INSERT', 'UPDATE']) {
            await sql(`CREATE TRIGGER combo_legacy_inventory_closed_${action.toLowerCase()}
                BEFORE ${action} ON combo_stock_allocations FOR EACH ROW
                BEGIN IF NEW.available_quantity <> 0 THEN
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Legacy combo allocations are closed';
                END IF; END`);
        }
    },
    async down() {
        throw new Error('Preserve independent combo inventory and movement history');
    }
};
