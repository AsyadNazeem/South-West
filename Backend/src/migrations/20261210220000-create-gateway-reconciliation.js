'use strict';

module.exports = {
    async up(queryInterface) {
        await queryInterface.sequelize.query(`
            CREATE TABLE gateway_reconciliation (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
                provider VARCHAR(32) NOT NULL,
                environment ENUM('sandbox', 'live') NOT NULL,
                evidence_kind ENUM('payment', 'refund') NOT NULL,
                event_digest CHAR(64) NOT NULL,
                reason_code VARCHAR(64) NOT NULL,
                created_at DATETIME(3) NOT NULL,
                last_seen_at DATETIME(3) NOT NULL,

                PRIMARY KEY (id),

                UNIQUE KEY uq_gateway_reconciliation_reason (
                    provider,
                    environment,
                    evidence_kind,
                    event_digest,
                    reason_code
                ),

                KEY ix_gateway_reconciliation_queue (
                    provider,
                    environment,
                    last_seen_at,
                    id
                )
            )
            ENGINE=InnoDB
            DEFAULT CHARACTER SET ascii
            COLLATE ascii_bin
        `);
    },

    async down(queryInterface) {
        await queryInterface.dropTable(
            'gateway_reconciliation'
        );
    }
};
