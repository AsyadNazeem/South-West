'use strict';

module.exports = {
    async up(q) {
        await q.sequelize.query(`ALTER TABLE gateway_payment_outbox
            ADD COLUMN manual_retry_attempt INT UNSIGNED NULL,
            ADD COLUMN manual_retry_safe_history BOOLEAN NOT NULL DEFAULT FALSE`);
    },
    async down(q) {
        const [rows] = await q.sequelize.query(`SELECT payment_id FROM gateway_payment_outbox
            WHERE manual_retry_attempt IS NOT NULL LIMIT 1`);
        if (rows.length) throw new Error('Preserve gateway notification retry allowances before rollback');
        await q.sequelize.query(`ALTER TABLE gateway_payment_outbox
            DROP COLUMN manual_retry_attempt, DROP COLUMN manual_retry_safe_history`);
    }
};
