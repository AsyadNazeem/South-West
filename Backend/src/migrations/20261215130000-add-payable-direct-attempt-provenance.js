'use strict';

const existing = "'synthetic_test','payable_sdk_sandbox','legacy_unknown','live_provider'";

async function setProvenance(q, choices) {
    await q.sequelize.query(`ALTER TABLE gateway_payment_attempts
        MODIFY COLUMN provenance ENUM(${choices}) NOT NULL DEFAULT 'legacy_unknown'`);
}

module.exports = {
    async up(q) {
        await setProvenance(q, existing + ",'payable_direct_sandbox'");
    },
    async down(q) {
        const [rows] = await q.sequelize.query(`SELECT id FROM gateway_payment_attempts
            WHERE provenance='payable_direct_sandbox' LIMIT 1`);
        if (rows.length) throw new Error('Preserve PAYable Direct API attempt provenance before rollback');
        await setProvenance(q, existing);
    }
};
