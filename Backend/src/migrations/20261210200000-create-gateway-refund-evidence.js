'use strict';

module.exports = {
    async up(q) {
        await q.sequelize.query(`
            CREATE TABLE IF NOT EXISTS gateway_refund_evidence (
                id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                provider VARCHAR(32) NOT NULL,
                environment ENUM('sandbox','live') NOT NULL,
                event_digest CHAR(64) NOT NULL,
                provider_order_id VARCHAR(150) NOT NULL,
                provider_refund_transaction_id VARCHAR(150) NOT NULL,
                signed_check_value CHAR(128) NOT NULL,
                status ENUM(
                    'needs_reconciliation',
                    'reviewed'
                ) NOT NULL DEFAULT 'needs_reconciliation',
                created_at DATETIME(3) NOT NULL
                    DEFAULT CURRENT_TIMESTAMP(3),
                UNIQUE KEY uq_refund_evidence (
                    provider, environment, event_digest
                ),
                KEY ix_refund_evidence_order (
                    provider, environment, provider_order_id
                ),
                KEY ix_refund_evidence_queue (
                    environment, status, created_at
                )
            ) ENGINE=InnoDB
              DEFAULT CHARACTER SET ascii
              COLLATE ascii_bin
        `);
    },

    async down(q) {
        await q.sequelize.query(
            'DROP TABLE IF EXISTS gateway_refund_evidence'
        );
    }
};
