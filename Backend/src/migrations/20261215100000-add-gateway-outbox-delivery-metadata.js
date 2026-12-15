'use strict';

module.exports = {
    async up(q) {
        await q.sequelize.query(`ALTER TABLE gateway_payment_outbox
            ADD COLUMN last_attempt_at DATETIME(3) NULL,
            ADD COLUMN failure_category VARCHAR(40) NULL,
            ADD COLUMN acceptance_reference VARCHAR(120) NULL`);
    },
    async down(q) {
        const [rows] = await q.sequelize.query(`SELECT 1 FROM gateway_payment_outbox
            WHERE last_attempt_at IS NOT NULL OR failure_category IS NOT NULL
               OR acceptance_reference IS NOT NULL LIMIT 1`);
        if (rows.length) throw new Error('Preserve gateway notification delivery audit before rollback');
        await q.sequelize.query(`ALTER TABLE gateway_payment_outbox
            DROP COLUMN last_attempt_at, DROP COLUMN failure_category, DROP COLUMN acceptance_reference`);
    }
};
