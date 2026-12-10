'use strict';

module.exports = {
    async up(q) {
        await q.sequelize.query(`
            CREATE TABLE IF NOT EXISTS gateway_payment_evidence (
                id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                provider VARCHAR(32) NOT NULL,
                environment ENUM('sandbox','live') NOT NULL,
                event_digest CHAR(64) NOT NULL,
                merchant_invoice_ref VARCHAR(100) NOT NULL,
                provider_order_id VARCHAR(150) NOT NULL,
                provider_transaction_id VARCHAR(150) NOT NULL,
                signed_amount VARCHAR(64) NOT NULL,
                currency CHAR(3) NOT NULL,
                signed_status_code VARCHAR(32) NOT NULL,
                signed_merchant_key VARCHAR(512)
                    CHARACTER SET utf8mb4
                    COLLATE utf8mb4_bin NOT NULL,
                signed_check_value CHAR(128) NOT NULL,
                status ENUM(
                    'needs_reconciliation',
                    'settled'
                ) NOT NULL DEFAULT 'needs_reconciliation',
                created_at DATETIME(3) NOT NULL
                    DEFAULT CURRENT_TIMESTAMP(3),
                UNIQUE KEY uq_payment_evidence (
                    provider, environment, event_digest
                ),
                KEY ix_payment_evidence_invoice (
                    provider, environment, merchant_invoice_ref
                ),
                KEY ix_payment_evidence_queue (
                    environment, status, created_at
                )
            ) ENGINE=InnoDB
              DEFAULT CHARACTER SET ascii
              COLLATE ascii_bin
        `);
    },

    async down(q) {
        await q.sequelize.query(
            'DROP TABLE IF EXISTS gateway_payment_evidence'
        );
    }
};
