'use strict';

module.exports = {
    async up(q) {
        await q.sequelize.query(`CREATE TABLE gateway_refund_requests (
            refund_id BIGINT UNSIGNED PRIMARY KEY,
            payment_id BIGINT UNSIGNED NOT NULL,
            requested_by BIGINT UNSIGNED NOT NULL,
            approved_by BIGINT UNSIGNED NULL,
            idempotency_key CHAR(36) NOT NULL,
            reason VARCHAR(32) NOT NULL,
            state ENUM('requested','approved','rejected','withdrawn','prepared','submitted') NOT NULL,
            failure_category VARCHAR(40) NULL,
            requested_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
            approved_at DATETIME(3) NULL,
            updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
            UNIQUE KEY uq_refund_request_identity (payment_id,requested_by,idempotency_key),
            FOREIGN KEY (refund_id) REFERENCES gateway_refunds(id) ON DELETE RESTRICT,
            FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE RESTRICT
        ) ENGINE=InnoDB`);
    },
    async down(q) {
        const [rows] = await q.sequelize.query('SELECT refund_id FROM gateway_refund_requests LIMIT 1');
        if (rows.length) throw new Error('Preserve gateway refund request history before rollback');
        await q.dropTable('gateway_refund_requests');
    }
};
