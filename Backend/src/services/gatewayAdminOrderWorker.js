'use strict';

const { randomUUID } = require('node:crypto');
const { QueryTypes } = require('sequelize');

const {
    prepareAdminOrderNotification
} = require('./gatewayAdminOrderNotification');

const {
    sendAdminNewOrderEmail
} = require('./emailService');

const {
    sandboxEmailsDisabled
} = require('../config/sandboxEmailGate');

async function verifyLive(sequelize, transaction) {
    if (
        process.env.PAYABLE_ADMIN_ORDER_EMAIL_ENABLED !== 'true' ||
        sandboxEmailsDisabled() ||
        !require('../config/payableLiveGate').payableLiveOutboxEnabled()
    ) {
        throw new Error('ADMIN_ORDER_EMAIL_DISABLED');
    }

    await require('../config/payableLiveDatabaseIdentity')
        .verifyPayableLiveDatabaseIdentity(
            sequelize, process.env, transaction
        );
}

async function enqueueAdminOrders({ models }) {
    const { sequelize } = models;

    return sequelize.transaction(async transaction => {
        await verifyLive(sequelize, transaction);

        await sequelize.query(`
            INSERT INTO gateway_admin_order_outbox
                (payment_id, invoice_id)
            SELECT source.payment_id, source.invoice_id
            FROM gateway_payment_outbox source
            WHERE source.admin_notification_eligible_at IS NOT NULL
              AND EXISTS (
                  SELECT 1
                  FROM gateway_payment_attempts attempt
                  WHERE attempt.payment_id = source.payment_id
                    AND attempt.provider = 'payable'
                    AND attempt.environment = 'live'
                    AND attempt.provenance = 'live_provider'
                    AND attempt.status = 'confirmed'
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM gateway_admin_order_outbox target
                  WHERE target.payment_id = source.payment_id
              )
            ON DUPLICATE KEY UPDATE
                payment_id = gateway_admin_order_outbox.payment_id
        `, {
            transaction,
            logging: false
        });
    });
}

async function deliverNextAdminOrder({ models }) {
    const { sequelize } = models;

    await verifyLive(sequelize);

    const token = randomUUID();

    const row = await sequelize.transaction(async transaction => {
        await verifyLive(sequelize, transaction);

        const [next] = await sequelize.query(`
            SELECT payment_id, invoice_id, status
            FROM gateway_admin_order_outbox
            WHERE status IN ('pending', 'processing')
              AND available_at <= CURRENT_TIMESTAMP(3)
            ORDER BY available_at, payment_id
            LIMIT 1 FOR UPDATE SKIP LOCKED
        `, {
            type: QueryTypes.SELECT,
            transaction,
            logging: false
        });

        if (!next) return null;

        if (next.status === 'processing') {
            await sequelize.query(`
                UPDATE gateway_admin_order_outbox
                SET status='failed',
                    failure_category='acceptance_unknown',
                    claim_token=NULL
                WHERE payment_id=?
            `, {
                replacements: [next.payment_id],
                transaction,
                logging: false
            });

            return { blocked: true };
        }

        await sequelize.query(`
            UPDATE gateway_admin_order_outbox
            SET status='processing',
                claim_token=?,
                attempts=attempts+1,
                last_attempt_at=CURRENT_TIMESTAMP(3),
                available_at=TIMESTAMPADD(
                    SECOND, 600, CURRENT_TIMESTAMP(3)
                )
            WHERE payment_id=?
        `, {
            replacements: [token, next.payment_id],
            transaction,
            logging: false
        });

        return next;
    });

    if (!row) return 'idle';
    if (row.blocked) return 'failed';

    let status = 'failed';
    let category = 'preparation_failed';

    try {
        const details = await prepareAdminOrderNotification({
            models,
            paymentId: row.payment_id,
            invoiceId: row.invoice_id
        });

        await verifyLive(sequelize);

        const recipients = [
            ...new Set(
                (process.env.ORDER_NOTIFICATION_EMAIL || '')
                    .split(',')
                    .map(value => value.trim().toLowerCase())
                    .filter(Boolean)
            )
        ];

        if (!recipients.length) {
            throw new Error('ADMIN_RECIPIENT_MISSING');
        }

        const [, renewed] = await sequelize.transaction(
            async transaction => {
                await verifyLive(sequelize, transaction);

                return sequelize.query(`
                    UPDATE gateway_admin_order_outbox
                    SET available_at=TIMESTAMPADD(
                        SECOND, 600, CURRENT_TIMESTAMP(3)
                    )
                    WHERE payment_id=?
                      AND status='processing'
                      AND claim_token=?
                      AND available_at > CURRENT_TIMESTAMP(3)
                `, {
                    replacements: [row.payment_id, token],
                    type: QueryTypes.UPDATE,
                    transaction,
                    logging: false
                });
            }
        );

        if (!renewed) return 'lease_lost';

        category = 'acceptance_unknown';

        const result = await sendAdminNewOrderEmail(details);

        const accepted = Array.isArray(result?.accepted)
            ? result.accepted.map(value =>
                String(value).trim().toLowerCase())
            : [];

        if (
            accepted.length === recipients.length &&
            recipients.every(value => accepted.includes(value)) &&
            Array.isArray(result?.rejected) &&
            result.rejected.length === 0 &&
            (!result.pending || result.pending.length === 0)
        ) {
            status = 'sent';
            category = null;
        }
    } catch (error) {
        console.error('Admin order email:', category);
    }

    const [, affected] = await sequelize.transaction(
        async transaction => {
            await verifyLive(sequelize, transaction);

            return sequelize.query(`
                UPDATE gateway_admin_order_outbox
                SET status=?,
                    failure_category=?,
                    sent_at=IF(
                        ?='sent', CURRENT_TIMESTAMP(3), NULL
                    ),
                    claim_token=NULL
                WHERE payment_id=?
                  AND status='processing'
                  AND claim_token=?
            `, {
                replacements: [
                    status, category, status,
                    row.payment_id, token
                ],
                type: QueryTypes.UPDATE,
                transaction,
                logging: false
            });
        }
    );

    return affected ? status : 'lease_lost';
}

module.exports = {
    enqueueAdminOrders,
    deliverNextAdminOrder
};
