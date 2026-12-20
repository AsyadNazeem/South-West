'use strict';

module.exports = {
    async up(queryInterface) {
        await queryInterface.sequelize.query(`CREATE TABLE meta_advertising_grants (
            grant_id CHAR(50) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY, expires_at DATETIME(3) NOT NULL,
            revoked BOOLEAN NOT NULL DEFAULT FALSE, INDEX (expires_at)
        ) ENGINE=InnoDB`);
        await queryInterface.sequelize.query(`CREATE TABLE meta_purchase_outbox (
            order_id BIGINT UNSIGNED PRIMARY KEY, event_id CHAR(36) NOT NULL UNIQUE,
            grant_id CHAR(50) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, method ENUM('cash','card') NOT NULL,
            payload JSON NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
            next_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), lease CHAR(36) NULL,
            attempts INT UNSIGNED NOT NULL DEFAULT 0, finished BOOLEAN NOT NULL DEFAULT FALSE,
            INDEX (finished, next_at), INDEX (grant_id)
        ) ENGINE=InnoDB`);
    },
    async down(queryInterface) {
        await queryInterface.dropTable('meta_purchase_outbox');
        await queryInterface.dropTable('meta_advertising_grants');
    }
};
