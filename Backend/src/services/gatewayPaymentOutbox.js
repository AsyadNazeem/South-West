'use strict';

const { randomUUID } = require('node:crypto');
const { QueryTypes } = require('sequelize');

const MAX_ATTEMPTS = 5;

// No production scheduler or transport is registered.
// External delivery requires transport-level deduplication.
async function deliverNext({ sequelize, transport }) {
    if (typeof transport !== 'function') {
        return 'disabled';
    }

    const token = randomUUID();

    const row = await sequelize.transaction(async transaction => {
        // Expired final claims require manual review.
        // Their external delivery outcome may be unknown.
        await sequelize.query(`
            UPDATE gateway_payment_outbox
            SET status='failed', claim_token=NULL
            WHERE status IN ('pending','processing')
              AND attempts >= ?
              AND available_at <= CURRENT_TIMESTAMP(3)`,
        {
            replacements: [MAX_ATTEMPTS],
            transaction
        });

        const [next] = await sequelize.query(`
            SELECT payment_id, invoice_id, attempts
            FROM gateway_payment_outbox
            WHERE status IN ('pending','processing')
              AND attempts < ?
              AND available_at <= CURRENT_TIMESTAMP(3)
            ORDER BY available_at, payment_id
            LIMIT 1 FOR UPDATE SKIP LOCKED`,
        {
            replacements: [MAX_ATTEMPTS],
            type: QueryTypes.SELECT,
            transaction
        });

        if (!next) return null;

        await sequelize.query(`
            UPDATE gateway_payment_outbox
            SET status='processing',
                claim_token=?,
                attempts=attempts+1,
                available_at=CURRENT_TIMESTAMP(3)
                    + INTERVAL 5 MINUTE
            WHERE payment_id=?`,
        {
            replacements: [token, next.payment_id],
            transaction
        });

        return next;
    });

    if (!row) return 'idle';

    let sent = true;

    try {
        await transport({
            paymentId: row.payment_id,
            invoiceId: row.invoice_id,
            idempotencyKey:
                'gateway-payment-confirmed:' + row.payment_id
        });
    } catch {
        sent = false;
    }

    const exhausted =
        Number(row.attempts) + 1 >= MAX_ATTEMPTS;

    let update;

    if (sent) {
        update =
            "status='sent', sent_at=CURRENT_TIMESTAMP(3)";
    } else if (exhausted) {
        update = "status='failed'";
    } else {
        update =
            "status='pending', " +
            "available_at=CURRENT_TIMESTAMP(3) " +
            "+ INTERVAL 1 MINUTE";
    }

    const [, affected] = await sequelize.query(
        'UPDATE gateway_payment_outbox SET ' + update +
        ', claim_token=NULL WHERE payment_id=? ' +
        "AND status='processing' AND claim_token=?",
        {
            replacements: [row.payment_id, token],
            type: QueryTypes.UPDATE
        }
    );

    if (!affected) return 'lease_lost';
    if (sent) return 'sent';

    return exhausted ? 'failed' : 'retry';
}

module.exports = {
    deliverNext,
    MAX_ATTEMPTS
};
