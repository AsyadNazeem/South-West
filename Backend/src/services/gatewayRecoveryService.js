'use strict';

const {
    randomBytes,
    createHash
} = require('node:crypto');

const TTL_MS = 30 * 24 * 60 * 60 * 1000;

function recoveryError() {
    return Object.assign(
        new Error('RECOVERY_UNAVAILABLE'),
        { code: 'RECOVERY_UNAVAILABLE' }
    );
}

function validId(value) {
    if (
        typeof value === 'number' &&
        !Number.isSafeInteger(value)
    ) {
        return false;
    }

    if (!['string', 'number', 'bigint'].includes(typeof value)) {
        return false;
    }

    const id = String(value);

    return /^[1-9][0-9]{0,19}$/.test(id) &&
        BigInt(id) <= 18446744073709551615n;
}

function validToken(value) {
    return typeof value === 'string' &&
        /^[a-f0-9]{64}$/.test(value);
}

function digest(token) {
    return createHash('sha256')
        .update(token)
        .digest('hex');
}

function createGatewayRecovery({
    models,
    enabled = false,
    now = Date.now,
    verifyTransaction
} = {}) {
    if (enabled !== true || !models?.sequelize) {
        throw recoveryError();
    }

    const {
        sequelize,
        Order,
        Payment,
        GuestCheckoutSession,
        GuestCheckoutIdempotency
    } = models;

    async function issue({ orderId, checkoutToken }) {
        if (!validId(orderId) || !validToken(checkoutToken)) {
            throw recoveryError();
        }

        try {
            return await sequelize.transaction(
                async transaction => {
                    if (verifyTransaction) await verifyTransaction(transaction);
                    const order = await Order.findByPk(
                        orderId,
                        {
                            transaction,
                            lock: transaction.LOCK.UPDATE
                        }
                    );

                    if (
                        !order ||
                        order.order_type !== 'online' ||
                        order.customer_id != null
                    ) {
                        throw recoveryError();
                    }

                    const payments = await Payment.findAll({
                        where: { order_id: order.id },
                        transaction,
                        lock: transaction.LOCK.UPDATE
                    });

                    if (
                        payments.length !== 1 ||
                        payments[0].payment_method !== 'card'
                    ) {
                        throw recoveryError();
                    }

                    const session =
                        await GuestCheckoutSession.findOne({
                            where: {
                                token_hash: digest(checkoutToken)
                            },
                            transaction
                        });

                    const currentTime = now();

                    if (
                        !session ||
                        !session.consumed_at ||
                        !Number.isFinite(currentTime) ||
                        !Number.isFinite(
                            new Date(session.expires_at).getTime()
                        ) ||
                        new Date(session.expires_at).getTime() <=
                            currentTime
                    ) {
                        throw recoveryError();
                    }

                    const record =
                        await GuestCheckoutIdempotency.findOne({
                            where: {
                                guest_checkout_session_id:
                                    session.id,
                                order_id: order.id
                            },
                            transaction
                        });

                    if (!record) {
                        throw recoveryError();
                    }

                    const token = randomBytes(32).toString('hex');
                    const createdAt = new Date(currentTime);
                    const expiresAt = new Date(
                        currentTime + TTL_MS
                    );

                    // Serialize issuance through the order lock.
                    // A replacement revokes earlier credentials.
                    await sequelize.query(`
                        UPDATE gateway_recovery_tokens
                        SET revoked_at = :createdAt
                        WHERE order_id = :orderId
                          AND revoked_at IS NULL
                    `, {
                        replacements: {
                            orderId: String(order.id),
                            createdAt
                        },
                        transaction
                    });

                    await sequelize.query(`
                        INSERT INTO gateway_recovery_tokens (
                            order_id,
                            token_hash,
                            created_at,
                            expires_at
                        ) VALUES (
                            :orderId,
                            :tokenHash,
                            :createdAt,
                            :expiresAt
                        )
                    `, {
                        replacements: {
                            orderId: String(order.id),
                            tokenHash: digest(token),
                            createdAt,
                            expiresAt
                        },
                        transaction
                    });

                    return {
                        orderId: String(order.id),
                        recoveryToken: token,
                        expiresAt: expiresAt.toISOString()
                    };
                }
            );
        } catch {
            throw recoveryError();
        }
    }

    async function authorize({
        orderId,
        recoveryToken,
        transaction
    }) {
        if (
            !validId(orderId) ||
            !validToken(recoveryToken) ||
            !transaction
        ) {
            throw recoveryError();
        }

        try {
            const currentTime = now();

            if (!Number.isFinite(currentTime)) {
                throw recoveryError();
            }

            const [rows] = await sequelize.query(`
                SELECT id
                FROM gateway_recovery_tokens
                WHERE order_id = :orderId
                  AND token_hash = :tokenHash
                  AND revoked_at IS NULL
                  AND expires_at > :currentTime
                LIMIT 1
            `, {
                replacements: {
                    orderId: String(orderId),
                    tokenHash: digest(recoveryToken),
                    currentTime: new Date(currentTime)
                },
                transaction
            });

            if (rows.length !== 1) {
                throw recoveryError();
            }

            return true;
        } catch {
            throw recoveryError();
        }
    }

    return Object.freeze({
        issue,
        authorize
    });
}

module.exports = {
    createGatewayRecovery
};
