'use strict';

module.exports = {
    async up(queryInterface) {
        await queryInterface.sequelize.query(`
            CREATE TABLE IF NOT EXISTS gateway_payment_recovery_audit (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                provider VARCHAR(32) NOT NULL,
                environment ENUM('sandbox','live') NOT NULL,
                event_digest CHAR(64) NOT NULL,
                admin_id BIGINT UNSIGNED NOT NULL,
                status ENUM(
                    'processing', 'settled',
                    'needs_reconciliation', 'failed'
                ) NOT NULL,
                result_code VARCHAR(64) NULL,
                created_at DATETIME(3) NOT NULL,
                updated_at DATETIME(3) NOT NULL,
                KEY ix_gateway_recovery_rate_limit
                    (provider, environment, event_digest, created_at),
                KEY ix_gateway_recovery_admin
                    (admin_id, created_at),
                CONSTRAINT fk_gateway_recovery_evidence
                    FOREIGN KEY (provider, environment, event_digest)
                    REFERENCES gateway_payment_evidence (provider, environment, event_digest)
                    ON DELETE RESTRICT
            ) ENGINE=InnoDB
              DEFAULT CHARACTER SET ascii
              COLLATE ascii_bin
        `);
    },

    async down(queryInterface) {
        const [rows] = await queryInterface.sequelize.query(`
            SELECT COUNT(*) AS count
            FROM gateway_payment_recovery_audit
        `);
        if (Number(rows[0].count) > 0) {
            throw new Error('Preserve gateway recovery audit before rollback');
        }
        await queryInterface.sequelize.query(
            'DROP TABLE IF EXISTS gateway_payment_recovery_audit'
        );
    }
};
