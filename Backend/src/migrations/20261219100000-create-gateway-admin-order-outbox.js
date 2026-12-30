'use strict';

module.exports = {
    async up(q) {
        const columns = await q.describeTable(
            'gateway_payment_outbox'
        );

        if (!columns.admin_notification_eligible_at) {
            await q.sequelize.query(`
                ALTER TABLE gateway_payment_outbox
                ADD COLUMN admin_notification_eligible_at
                    DATETIME(3) NULL DEFAULT NULL
            `);
        }

        await q.sequelize.query(`
            ALTER TABLE gateway_payment_outbox
            MODIFY COLUMN admin_notification_eligible_at
                DATETIME(3) NULL DEFAULT CURRENT_TIMESTAMP(3)
        `);

        await q.sequelize.query(`
            CREATE TABLE IF NOT EXISTS gateway_admin_order_outbox (
                payment_id BIGINT UNSIGNED PRIMARY KEY,
                invoice_id BIGINT UNSIGNED NOT NULL UNIQUE,
                status ENUM(
                    'pending',
                    'processing',
                    'sent',
                    'failed'
                ) NOT NULL DEFAULT 'pending',
                attempts INT UNSIGNED NOT NULL DEFAULT 0,
                available_at DATETIME(3) NOT NULL
                    DEFAULT CURRENT_TIMESTAMP(3),
                claim_token CHAR(36) NULL,
                last_attempt_at DATETIME(3) NULL,
                sent_at DATETIME(3) NULL,
                failure_category VARCHAR(40) NULL,
                created_at DATETIME(3) NOT NULL
                    DEFAULT CURRENT_TIMESTAMP(3),
                INDEX ix_admin_order_outbox_ready
                    (status, available_at),
                FOREIGN KEY (payment_id)
                    REFERENCES payments(id)
                    ON DELETE RESTRICT,
                FOREIGN KEY (invoice_id)
                    REFERENCES invoices(id)
                    ON DELETE RESTRICT
            ) ENGINE=InnoDB
        `);
    },

    async down(q) {
        const [rows] = await q.sequelize.query(
            'SELECT 1 FROM gateway_admin_order_outbox LIMIT 1'
        );

        if (rows.length) {
            throw new Error(
                'Preserve Admin notification delivery history'
            );
        }

        await q.dropTable('gateway_admin_order_outbox');

        await q.removeColumn(
            'gateway_payment_outbox',
            'admin_notification_eligible_at'
        );
    }
};
