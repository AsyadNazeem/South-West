'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');

const {
    Sequelize,
    DataTypes: D
} = require('sequelize');

const {
    randomBytes,
    createHash
} = require('node:crypto');

const migration = require(
    '../migrations/20261210210000-create-gateway-recovery-tokens'
);

const {
    createGatewayRecovery
} = require('../services/gatewayRecoveryService');

function hash(value) {
    return createHash('sha256')
        .update(value)
        .digest('hex');
}

test(
    'recovery credentials on disposable MySQL',
    { skip: !process.env.PG6_TEST_SOCKET },
    async t => {
        const socketPath = process.env.PG6_TEST_SOCKET;

        assert.match(
            socketPath,
            /^\/tmp\/sw-pg6-db\.[A-Za-z0-9]+\/mysql\.sock$/
        );

        const admin = await mysql.createConnection({
            user: 'root',
            socketPath
        });

        const [[server]] = await admin.query(`
            SELECT
                @@datadir AS dir,
                @@skip_networking AS isolated
        `);

        assert.equal(Number(server.isolated), 1);

        assert.equal(
            server.dir
                .replace(/^\/private/, '')
                .replace(/\/$/, ''),
            socketPath.replace(/mysql\.sock$/, 'data')
        );

        const database =
            'pg6_test_' + randomBytes(10).toString('hex');

        await admin.query('CREATE DATABASE ' + database);

        const db = new Sequelize(
            database,
            'root',
            '',
            {
                dialect: 'mysql',
                dialectOptions: { socketPath },
                logging: false
            }
        );

        t.after(async () => {
            try {
                await db.close();
                await admin.query(
                    'DROP DATABASE ' + database
                );
            } finally {
                await admin.end();
            }
        });

        const id = () => ({
            type: D.BIGINT.UNSIGNED,
            primaryKey: true,
            autoIncrement: true
        });

        const Order = db.define('Order', {
            id: id(),
            order_type: D.STRING,
            customer_id: D.BIGINT.UNSIGNED
        }, {
            tableName: 'orders',
            timestamps: false
        });

        const Payment = db.define('Payment', {
            id: id(),
            order_id: D.BIGINT.UNSIGNED,
            payment_method: D.STRING
        }, {
            tableName: 'payments',
            timestamps: false
        });

        const GuestCheckoutSession = db.define(
            'GuestCheckoutSession',
            {
                id: id(),
                token_hash: D.STRING(64),
                consumed_at: D.DATE,
                expires_at: D.DATE
            },
            {
                tableName: 'guest_checkout_sessions',
                timestamps: false
            }
        );

        const GuestCheckoutIdempotency = db.define(
            'GuestCheckoutIdempotency',
            {
                id: id(),
                guest_checkout_session_id:
                    D.BIGINT.UNSIGNED,
                order_id: D.BIGINT.UNSIGNED
            },
            {
                tableName: 'guest_checkout_idempotencies',
                timestamps: false
            }
        );

        await Order.sync();
        await Payment.sync();
        await GuestCheckoutSession.sync();
        await GuestCheckoutIdempotency.sync();

        const qi = db.getQueryInterface();

        await migration.up(qi);

        const models = {
            sequelize: db,
            Order,
            Payment,
            GuestCheckoutSession,
            GuestCheckoutIdempotency
        };

        const initialTime = Date.UTC(2026, 11, 10);
        let currentTime = initialTime;

        const recovery = createGatewayRecovery({
            models,
            enabled: true,
            now: () => currentTime
        });

        async function fixture({
            method = 'card',
            customerId = null
        } = {}) {
            currentTime = initialTime;

            const checkoutToken =
                randomBytes(32).toString('hex');

            const order = await Order.create({
                order_type: 'online',
                customer_id: customerId
            });

            await Payment.create({
                order_id: order.id,
                payment_method: method
            });

            const session =
                await GuestCheckoutSession.create({
                    token_hash: hash(checkoutToken),
                    consumed_at: new Date(
                        initialTime - 1000
                    ),
                    expires_at: new Date(
                        initialTime + 60000
                    )
                });

            await GuestCheckoutIdempotency.create({
                guest_checkout_session_id: session.id,
                order_id: order.id
            });

            return {
                orderId: String(order.id),
                checkoutToken,
                session
            };
        }

        async function issue(f) {
            return recovery.issue({
                orderId: f.orderId,
                checkoutToken: f.checkoutToken
            });
        }

        async function authorize(orderId, recoveryToken) {
            return db.transaction(transaction =>
                recovery.authorize({
                    orderId,
                    recoveryToken,
                    transaction
                })
            );
        }

        async function records(orderId) {
            const [rows] = await db.query(`
                SELECT *
                FROM gateway_recovery_tokens
                WHERE order_id = :orderId
                ORDER BY id
            `, {
                replacements: { orderId }
            });

            return rows;
        }

        await t.test(
            'migration creates recovery table',
            async () => {
                const tables = await qi.showAllTables();

                assert.ok(
                    tables.includes(
                        'gateway_recovery_tokens'
                    )
                );
            }
        );

        await t.test(
            'issued credential authorizes its guest order',
            async () => {
                const f = await fixture();
                const result = await issue(f);

                assert.equal(
                    await authorize(
                        f.orderId,
                        result.recoveryToken
                    ),
                    true
                );
            }
        );

        await t.test(
            'database stores hash instead of raw token',
            async () => {
                const f = await fixture();
                const result = await issue(f);
                const rows = await records(f.orderId);

                assert.equal(rows.length, 1);

                assert.equal(
                    rows[0].token_hash,
                    hash(result.recoveryToken)
                );

                assert.notEqual(
                    rows[0].token_hash,
                    result.recoveryToken
                );
            }
        );

        await t.test(
            'credential cannot access another order',
            async () => {
                const first = await fixture();
                const second = await fixture();
                const result = await issue(first);

                await assert.rejects(
                    authorize(
                        second.orderId,
                        result.recoveryToken
                    ),
                    { code: 'RECOVERY_UNAVAILABLE' }
                );
            }
        );

        await t.test(
            'unknown credential is rejected',
            async () => {
                const f = await fixture();
                await issue(f);

                await assert.rejects(
                    authorize(
                        f.orderId,
                        randomBytes(32).toString('hex')
                    ),
                    { code: 'RECOVERY_UNAVAILABLE' }
                );
            }
        );

        await t.test(
            'recovery survives checkout token expiration',
            async () => {
                const f = await fixture();
                const result = await issue(f);

                currentTime += 120000;

                await assert.rejects(
                    issue(f),
                    { code: 'RECOVERY_UNAVAILABLE' }
                );

                assert.equal(
                    await authorize(
                        f.orderId,
                        result.recoveryToken
                    ),
                    true
                );
            }
        );

        await t.test(
            'expired recovery credential is rejected',
            async () => {
                const f = await fixture();
                const result = await issue(f);

                currentTime = Date.parse(
                    result.expiresAt
                );

                await assert.rejects(
                    authorize(
                        f.orderId,
                        result.recoveryToken
                    ),
                    { code: 'RECOVERY_UNAVAILABLE' }
                );
            }
        );

        await t.test(
            'rotation revokes previous credential',
            async () => {
                const f = await fixture();

                const first = await issue(f);
                const second = await issue(f);

                await assert.rejects(
                    authorize(
                        f.orderId,
                        first.recoveryToken
                    ),
                    { code: 'RECOVERY_UNAVAILABLE' }
                );

                assert.equal(
                    await authorize(
                        f.orderId,
                        second.recoveryToken
                    ),
                    true
                );

                const rows = await records(f.orderId);

                assert.equal(rows.length, 2);
                assert.ok(rows[0].revoked_at);
                assert.equal(rows[1].revoked_at, null);
            }
        );

        await t.test(
            'concurrent rotation leaves one active credential',
            async () => {
                const f = await fixture();

                const results = await Promise.all(
                    Array.from(
                        { length: 8 },
                        () => issue(f)
                    )
                );

                const rows = await records(f.orderId);

                const active = rows.filter(
                    row => row.revoked_at === null
                );

                assert.equal(rows.length, 8);
                assert.equal(active.length, 1);

                let authorized = 0;

                for (const result of results) {
                    try {
                        await authorize(
                            f.orderId,
                            result.recoveryToken
                        );

                        authorized++;
                    } catch (error) {
                        assert.equal(
                            error.code,
                            'RECOVERY_UNAVAILABLE'
                        );
                    }
                }

                assert.equal(authorized, 1);
            }
        );

        await t.test(
            'failed rotation preserves previous credential',
            async () => {
                const f = await fixture();
                const first = await issue(f);

                await db.query(`
                    CREATE TRIGGER recovery_insert_failure
                    BEFORE INSERT
                    ON gateway_recovery_tokens
                    FOR EACH ROW
                    SIGNAL SQLSTATE '45000'
                    SET MESSAGE_TEXT =
                        'Synthetic insert failure'
                `);

                try {
                    await assert.rejects(
                        issue(f),
                        { code: 'RECOVERY_UNAVAILABLE' }
                    );
                } finally {
                    await db.query(`
                        DROP TRIGGER
                        recovery_insert_failure
                    `);
                }

                const rows = await records(f.orderId);

                assert.equal(rows.length, 1);
                assert.equal(rows[0].revoked_at, null);

                assert.equal(
                    await authorize(
                        f.orderId,
                        first.recoveryToken
                    ),
                    true
                );
            }
        );

        await t.test(
            'COD order cannot receive recovery token',
            async () => {
                const f = await fixture({
                    method: 'cash'
                });

                await assert.rejects(
                    issue(f),
                    { code: 'RECOVERY_UNAVAILABLE' }
                );

                assert.equal(
                    (await records(f.orderId)).length,
                    0
                );
            }
        );

        await t.test(
            'registered order cannot receive guest token',
            async () => {
                const f = await fixture({
                    customerId: '50'
                });

                await assert.rejects(
                    issue(f),
                    { code: 'RECOVERY_UNAVAILABLE' }
                );
            }
        );

        await t.test(
            'unrelated checkout session cannot issue token',
            async () => {
                const first = await fixture();
                const second = await fixture();

                await assert.rejects(
                    recovery.issue({
                        orderId: first.orderId,
                        checkoutToken:
                            second.checkoutToken
                    }),
                    { code: 'RECOVERY_UNAVAILABLE' }
                );
            }
        );

        await t.test(
            'database rejects duplicate token hash',
            async () => {
                const f = await fixture();
                const result = await issue(f);

                await assert.rejects(
                    db.query(`
                        INSERT INTO gateway_recovery_tokens (
                            order_id,
                            token_hash,
                            created_at,
                            expires_at
                        ) VALUES (
                            :orderId,
                            :tokenHash,
                            NOW(),
                            DATE_ADD(NOW(), INTERVAL 1 DAY)
                        )
                    `, {
                        replacements: {
                            orderId: f.orderId,
                            tokenHash: hash(
                                result.recoveryToken
                            )
                        }
                    })
                );
            }
        );

        await t.test(
            'database enforces order foreign key',
            async () => {
                await assert.rejects(
                    db.query(`
                        INSERT INTO gateway_recovery_tokens (
                            order_id,
                            token_hash,
                            created_at,
                            expires_at
                        ) VALUES (
                            999999999,
                            :tokenHash,
                            NOW(),
                            DATE_ADD(NOW(), INTERVAL 1 DAY)
                        )
                    `, {
                        replacements: {
                            tokenHash: hash(
                                randomBytes(32).toString('hex')
                            )
                        }
                    })
                );
            }
        );

        await t.test(
            'migration rollback and reapplication succeed',
            async () => {
                await migration.down(qi);

                assert.equal(
                    (await qi.showAllTables()).includes(
                        'gateway_recovery_tokens'
                    ),
                    false
                );

                await migration.up(qi);

                const [rows] = await db.query(`
                    SELECT COUNT(*) AS total
                    FROM gateway_recovery_tokens
                `);

                assert.equal(Number(rows[0].total), 0);
            }
        );
    }
);
