'use strict';

module.exports = {
    async up(queryInterface) {
        await queryInterface.sequelize.query(`
            CREATE TABLE gateway_recovery_tokens (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                order_id BIGINT UNSIGNED NOT NULL,
                token_hash CHAR(64)
                    CHARACTER SET ascii
                    COLLATE ascii_bin NOT NULL,
                created_at DATETIME(3) NOT NULL,
                expires_at DATETIME(3) NOT NULL,
                revoked_at DATETIME(3) NULL,
                PRIMARY KEY (id),
                UNIQUE KEY uq_gateway_recovery_hash (token_hash),
                KEY idx_gateway_recovery_order (order_id),
                KEY idx_gateway_recovery_expiry (expires_at),
                CONSTRAINT fk_gateway_recovery_order
                    FOREIGN KEY (order_id)
                    REFERENCES orders(id)
                    ON DELETE RESTRICT
            ) ENGINE=InnoDB
        `);
    },

    async down(queryInterface) {
        await queryInterface.dropTable(
            'gateway_recovery_tokens'
        );
    }
};
