'use strict';

module.exports = {
    async up(q) {
        const columns = await q.describeTable(
            'gateway_payment_attempts'
        );

        const uid = columns.provider_session_uid;
        const indicator = columns.provider_status_indicator;

        if (uid || indicator) {
            if (!uid || !indicator ||
                uid.type.toUpperCase() !== 'VARCHAR(150)' ||
                indicator.type.toUpperCase() !== 'TEXT' ||
                uid.allowNull !== true ||
                indicator.allowNull !== true) {
                throw new Error('SESSION_SCHEMA_MISMATCH');
            }

            return;
        }

        await q.sequelize.query(`
            ALTER TABLE gateway_payment_attempts
            ADD COLUMN provider_session_uid VARCHAR(150) NULL,
            ADD COLUMN provider_status_indicator TEXT NULL
        `);
    },

    async down() {
        throw new Error('SESSION_DATA_DESTRUCTIVE_ROLLBACK_BLOCKED');
    }
};
