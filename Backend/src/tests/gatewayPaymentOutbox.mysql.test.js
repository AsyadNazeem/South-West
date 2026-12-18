'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Sequelize, QueryTypes } = require('sequelize');

const migration = require(
    '../migrations/20261211010000-create-gateway-invoice-records'
);

const deliveryMigration = require('../migrations/20261215100000-add-gateway-outbox-delivery-metadata');
const manualRetryMigration = require('../migrations/20261215120000-add-gateway-notification-manual-retry');

const {
    deliverNext,
    DeliveryFailure,
    MAX_ATTEMPTS
} = require('../services/gatewayPaymentOutbox');

test('isolated MySQL notification lifecycle', async t => {
    const socket = process.env.PG6_TEST_SOCKET;

    assert.match(
        socket || '',
        /^\/tmp\/sw-pg6-db\.[A-Za-z0-9]+\/mysql\.sock$/
    );

    const database =
        'pg6_test_' + randomBytes(8).toString('hex');

    const options = {
        dialect: 'mysql',
        dialectOptions: { socketPath: socket },
        logging: false,
        pool: { max: 5, min: 0 }
    };

    const root = new Sequelize(
        'mysql', 'root', '', options
    );

    let db;
    let created = false;

    try {
        const [server] = await root.query(`
            SELECT @@datadir AS dir,
                   @@skip_networking AS isolated
        `, { type: QueryTypes.SELECT });

        assert.equal(Number(server.isolated), 1);

        assert.equal(
            String(server.dir)
                .replace(/^\/private/, '')
                .replace(/\/$/, ''),
            socket.replace(/mysql\.sock$/, 'data')
        );

        await root.query(
            'CREATE DATABASE `' + database + '`'
        );

        created = true;

        db = new Sequelize(
            database, 'root', '', options
        );

        for (const table of [
            'payments',
            'invoices',
            'gateway_refunds'
        ]) {
            await db.query(
                'CREATE TABLE ' + table +
                ' (id BIGINT UNSIGNED PRIMARY KEY)' +
                ' ENGINE=InnoDB'
            );
        }

        const q = db.getQueryInterface();

        await migration.up(q);
        await deliveryMigration.up(q);
        await manualRetryMigration.up(q);

        async function seed(id, attempts = 0) {
            await db.query(
                'INSERT INTO payments (id) VALUES (?)',
                { replacements: [id] }
            );

            await db.query(
                'INSERT INTO invoices (id) VALUES (?)',
                { replacements: [id] }
            );

            await db.query(`
                INSERT INTO gateway_payment_outbox
                    (payment_id, invoice_id, attempts)
                VALUES (?, ?, ?)
            `, {
                replacements: [id, id, attempts]
            });
        }

        async function row(id) {
            const [result] = await db.query(`
                SELECT *
                FROM gateway_payment_outbox
                WHERE payment_id=?
            `, {
                replacements: [id],
                type: QueryTypes.SELECT
            });

            return result;
        }

        async function expire(id) {
            await db.query(`
                UPDATE gateway_payment_outbox
                SET available_at =
                    CURRENT_TIMESTAMP(3) - INTERVAL 1 SECOND
                WHERE payment_id=?
            `, {
                replacements: [id]
            });
        }

        async function clear() {
            await db.query(
                'DELETE FROM gateway_payment_outbox'
            );
        }

        await t.test(
            'Admin outbox migration excludes historical payments',
            async () => {
                const adminMigration = require(
                    '../migrations/20261219100000-create-gateway-admin-order-outbox'
                );

                await seed(900001);

                await adminMigration.up(q);
                await adminMigration.up(q);

                assert.equal(
                    (await row(900001)).admin_notification_eligible_at,
                    null
                );

                await seed(900002);

                assert.ok(
                    (await row(900002)).admin_notification_eligible_at
                );

                const tables = await q.showAllTables();

                assert.ok(
                    tables.includes('gateway_admin_order_outbox')
                );

                await db.query(`
                    INSERT INTO gateway_admin_order_outbox
                        (payment_id, invoice_id)
                    VALUES (900002, 900002)
                `);

                await assert.rejects(
                    db.query(`
                        INSERT INTO gateway_admin_order_outbox
                            (payment_id, invoice_id)
                        VALUES (900002, 900002)
                    `)
                );

                await assert.rejects(adminMigration.down(q));

                await db.query(`
                    DELETE FROM gateway_admin_order_outbox
                    WHERE payment_id=900002
                `);

                await adminMigration.down(q);

                await clear();

                await db.query(`
                    DELETE FROM invoices
                    WHERE id IN (900001, 900002)
                `);

                await db.query(`
                    DELETE FROM payments
                    WHERE id IN (900001, 900002)
                `);

                const columns = await q.describeTable(
                    'gateway_payment_outbox'
                );

                assert.equal(
                    columns.admin_notification_eligible_at,
                    undefined
                );
            }
        );

        await t.test(
            'Admin workers claim and deliver each notification once',
            async () => {
                const adminMigration = require(
                    '../migrations/20261219100000-create-gateway-admin-order-outbox'
                );

                const proxyquire = require('proxyquire').noCallThru();

                const previousFlag =
                    process.env.PAYABLE_ADMIN_ORDER_EMAIL_ENABLED;

                const previousRecipient =
                    process.env.ORDER_NOTIFICATION_EMAIL;

                let sends = 0;
                let uncertain = false;

                try {
                    await adminMigration.up(q);
                    await seed(900003);

                    await db.query(`
                        INSERT INTO gateway_admin_order_outbox
                            (payment_id, invoice_id)
                        VALUES (900003, 900003)
                    `);

                    process.env.PAYABLE_ADMIN_ORDER_EMAIL_ENABLED = 'true';
                    process.env.ORDER_NOTIFICATION_EMAIL =
                        'admin@example.invalid';

                    const worker = proxyquire(
                        '../services/gatewayAdminOrderWorker',
                        {
                            '../config/payableLiveGate': {
                                payableLiveOutboxEnabled: () => true
                            },
                            '../config/payableLiveDatabaseIdentity': {
                                verifyPayableLiveDatabaseIdentity:
                                    async sequelize => {
                                        assert.equal(sequelize, db);
                                    }
                            },
                            '../config/sandboxEmailGate': {
                                sandboxEmailsDisabled: () => false
                            },
                            './gatewayAdminOrderNotification': {
                                prepareAdminOrderNotification:
                                    async () => ({
                                        orderNumber: 'TEST-900003'
                                    })
                            },
                            './emailService': {
                                sendAdminNewOrderEmail: async () => {
                                    sends++;

                                    if (uncertain) {
                                        return {
                                            accepted: [],
                                            rejected: [],
                                            pending: ['admin@example.invalid']
                                        };
                                    }

                                    return {
                                        accepted: ['admin@example.invalid'],
                                        rejected: [],
                                        pending: []
                                    };
                                }
                            }
                        }
                    );

                    const models = { sequelize: db };

                    const results = await Promise.all([
                        worker.deliverNextAdminOrder({ models }),
                        worker.deliverNextAdminOrder({ models })
                    ]);

                    assert.deepEqual(
                        results.sort(),
                        ['idle', 'sent']
                    );

                    assert.equal(sends, 1);

                    assert.equal(
                        await worker.deliverNextAdminOrder({ models }),
                        'idle'
                    );

                    const [saved] = await db.query(`
                        SELECT status, attempts, sent_at
                        FROM gateway_admin_order_outbox
                        WHERE payment_id=900003
                    `, { type: QueryTypes.SELECT });

                    assert.equal(saved.status, 'sent');
                    assert.equal(Number(saved.attempts), 1);
                    assert.ok(saved.sent_at);

                    // Uncertain SMTP acceptance must not be replayed.
                    uncertain = true;

                    await db.query(`
                        UPDATE gateway_admin_order_outbox
                        SET status='pending',
                            available_at=CURRENT_TIMESTAMP(3)
                        WHERE payment_id=900003
                    `);

                    assert.equal(
                        await worker.deliverNextAdminOrder({ models }),
                        'failed'
                    );

                    assert.equal(sends, 2);

                    assert.equal(
                        await worker.deliverNextAdminOrder({ models }),
                        'idle'
                    );

                    assert.equal(sends, 2);

                    const [failed] = await db.query(`
                        SELECT status, failure_category
                        FROM gateway_admin_order_outbox
                        WHERE payment_id=900003
                    `, { type: QueryTypes.SELECT });

                    assert.equal(failed.status, 'failed');
                    assert.equal(
                        failed.failure_category,
                        'acceptance_unknown'
                    );

                    // Expired processing claims must not resend.
                    await db.query(`
                        UPDATE gateway_admin_order_outbox
                        SET status='processing',
                            available_at=CURRENT_TIMESTAMP(3)
                                - INTERVAL 1 SECOND
                        WHERE payment_id=900003
                    `);

                    assert.equal(
                        await worker.deliverNextAdminOrder({ models }),
                        'failed'
                    );

                    assert.equal(sends, 2);

                } finally {
                    if (previousFlag === undefined) {
                        delete process.env.PAYABLE_ADMIN_ORDER_EMAIL_ENABLED;
                    } else {
                        process.env.PAYABLE_ADMIN_ORDER_EMAIL_ENABLED =
                            previousFlag;
                    }

                    if (previousRecipient === undefined) {
                        delete process.env.ORDER_NOTIFICATION_EMAIL;
                    } else {
                        process.env.ORDER_NOTIFICATION_EMAIL =
                            previousRecipient;
                    }

                    await db.query(`
                        DELETE FROM gateway_admin_order_outbox
                        WHERE payment_id=900003
                    `);

                    await adminMigration.down(q);
                    await clear();

                    await db.query(
                        'DELETE FROM invoices WHERE id=900003'
                    );

                    await db.query(
                        'DELETE FROM payments WHERE id=900003'
                    );
                }
            }
        );

        const rejectTransport = async () => {
            throw new DeliveryFailure('not_accepted');
        };

        await t.test(
            'migration creates required tables',
            async () => {
                const tables = await q.showAllTables();

                assert.ok(
                    tables.includes('gateway_payment_outbox')
                );

                assert.ok(tables.includes(
                    'gateway_invoice_refund_adjustments'
                ));
            }
        );

        await t.test(
            'successful notification is not selected again',
            async () => {
                await seed(1);

                let sends = 0;

                const transport = async payload => {
                    sends++;

                    assert.equal(
                        payload.idempotencyKey,
                        'gateway-payment-confirmed:1'
                    );
                    return { accepted: true, reference: 'fixture-accepted-1' };
                };

                assert.equal(await deliverNext({
                    sequelize: db, transport
                }), 'sent');

                assert.equal((await row(1)).status, 'sent');
                assert.equal((await row(1)).acceptance_reference, 'fixture-accepted-1');
                assert.ok((await row(1)).last_attempt_at);

                assert.equal(await deliverNext({
                    sequelize: db, transport
                }), 'idle');

                assert.equal(sends, 1);

                await clear();
            }
        );

        await t.test(
            'retry limit persists terminal failure',
            async () => {
                await seed(2);

                for (let i = 1; i <= MAX_ATTEMPTS; i++) {
                    const result = await deliverNext({
                        sequelize: db,
                        transport: rejectTransport
                    });

                    assert.equal(
                        result,
                        i === MAX_ATTEMPTS
                            ? 'failed'
                            : 'retry'
                    );

                    assert.equal(
                        Number((await row(2)).attempts),
                        i
                    );

                    await expire(2);
                }

                assert.equal(
                    (await row(2)).status,
                    'failed'
                );

                assert.equal(await deliverNext({
                    sequelize: db,
                    transport: async () =>
                        assert.fail('Exhausted notification')
                }), 'idle');

                await clear();
            }
        );

        await t.test(
            'expired final claim becomes failed',
            async () => {
                await seed(3, MAX_ATTEMPTS);

                await db.query(`
                    UPDATE gateway_payment_outbox
                    SET status='processing',
                        claim_token='expired-worker'
                    WHERE payment_id=3
                `);

                await expire(3);

                assert.equal(await deliverNext({
                    sequelize: db,
                    transport: async () =>
                        assert.fail('Unexpected delivery')
                }), 'failed');

                const result = await row(3);

                assert.equal(result.status, 'failed');
                assert.equal(result.failure_category, 'acceptance_unknown');
                assert.equal(result.claim_token, null);

                await clear();
            }
        );

        await t.test(
            'concurrent workers claim a notification once',
            async () => {
                await seed(4);

                let sends = 0;
                let release;
                let started;

                const entered = new Promise(resolve => {
                    started = resolve;
                });

                const hold = new Promise(resolve => {
                    release = resolve;
                });

                const first = deliverNext({
                    sequelize: db,
                    transport: async () => {
                        sends++;
                        started();
                        await hold;
                        return { accepted: true };
                    }
                });

                try {
                    await Promise.race([
                        entered,
                        first.then(() => {
                            throw new Error(
                                'Worker did not enter transport'
                            );
                        })
                    ]);

                    const second = await deliverNext({
                        sequelize: db,
                        transport: async () => { sends++; }
                    });

                    assert.equal(second, 'idle');
                } finally {
                    release();
                    await first;
                }

                assert.equal(sends, 1);
                assert.equal((await row(4)).status, 'sent');

                await clear();
            }
        );

        await t.test(
            'expired claim can recover with stable identity',
            async () => {
                await seed(5, 1);

                await db.query(`
                    UPDATE gateway_payment_outbox
                    SET status='processing',
                        claim_token='previous-worker'
                    WHERE payment_id=5
                `);

                await expire(5);

                assert.equal(await deliverNext({
                    sequelize: db, deduplicates: true,
                    transport: async payload => {
                        assert.equal(
                            payload.idempotencyKey,
                            'gateway-payment-confirmed:5'
                        );
                        return { accepted: true };
                    }
                }), 'sent');

                const result = await row(5);

                assert.equal(Number(result.attempts), 2);
                assert.equal(result.claim_token, null);

                await clear();
            }
        );

        await t.test(
            'stale worker cannot overwrite recovered claim',
            async () => {
                await seed(6);

                let release;
                let started;

                const entered = new Promise(resolve => {
                    started = resolve;
                });

                const hold = new Promise(resolve => {
                    release = resolve;
                });

                const first = deliverNext({
                    sequelize: db,
                    transport: async () => {
                        started();
                        await hold;
                        return { accepted: true };
                    }
                });

                let firstResult;

                try {
                    await Promise.race([
                        entered,
                        first.then(() => {
                            throw new Error(
                                'Worker did not enter transport'
                            );
                        })
                    ]);

                    await expire(6);

                    assert.equal(await deliverNext({
                        sequelize: db, deduplicates: true,
                        transport: async () => ({ accepted: true })
                    }), 'sent');

                } finally {
                    release();
                    firstResult = await first;
                }

                assert.equal(firstResult, 'lease_lost');
                assert.equal((await row(6)).status, 'sent');

                await clear();
            }
        );

        await t.test('non-deduplicating restart and ambiguous timeout require review', async () => {
            await seed(8, 1);
            await db.query(`UPDATE gateway_payment_outbox SET status='processing',
                claim_token='crashed-worker' WHERE payment_id=8`);
            await expire(8);
            assert.equal(await deliverNext({ sequelize: db, transport: assert.fail }), 'failed');
            assert.equal((await row(8)).failure_category, 'acceptance_unknown');
            assert.equal(Number((await row(8)).attempts), 1);
            await clear();

            await seed(9);
            assert.equal(await deliverNext({ sequelize: db, policy: { timeoutMs: 5 },
                transport: (_, { signal }) => new Promise(resolve =>
                    signal.addEventListener('abort', resolve, { once: true }))
            }), 'failed');
            assert.equal((await row(9)).failure_category, 'acceptance_unknown');
            assert.equal(Number((await row(9)).manual_retry_safe_history), 0);
            assert.equal(await deliverNext({ sequelize: db, transport: assert.fail }), 'idle');
            await clear();
        });

        await t.test('known rejection backs off, preserves the audit and retries once due', async () => {
            await seed(10);
            assert.equal(await deliverNext({ sequelize: db, transport: rejectTransport,
                policy: { baseDelaySeconds: 93 } }), 'retry');
            const pending = await row(10);
            assert.ok(pending.available_at - pending.last_attempt_at >= 93000);
            assert.equal(pending.failure_category, 'not_accepted');
            assert.equal(Number(pending.manual_retry_safe_history), 1);
            assert.equal(await deliverNext({ sequelize: db, transport: assert.fail }), 'idle');
            await expire(10);
            assert.equal(await deliverNext({ sequelize: db, transport: async () => ({
                accepted: true, reference: 'captured-10'
            }) }), 'sent');
            assert.equal(Number((await row(10)).attempts), 2);
            await assert.rejects(deliveryMigration.down(q), /Preserve gateway notification delivery audit/);
            await clear();
        });

        await t.test('acceptance followed by an unacknowledged claim recovers using the same transport key', async () => {
            await seed(11);
            const accepted = new Set();
            let acceptances = 0;
            const transport = async event => {
                if (!accepted.has(event.idempotencyKey)) {
                    accepted.add(event.idempotencyKey);
                    acceptances++;
                    throw new DeliveryFailure('acceptance_unknown');
                }
                return { accepted: true, reference: 'capture-11' };
            };
            assert.equal(await deliverNext({ sequelize: db, transport, deduplicates: true }), 'retry');
            await db.query(`UPDATE gateway_payment_outbox SET status='processing',
                claim_token='crashed-worker' WHERE payment_id=11`);
            await expire(11);
            assert.equal(await deliverNext({ sequelize: db, transport, deduplicates: true }), 'sent');
            assert.equal(acceptances, 1);
            assert.equal((await row(11)).acceptance_reference, 'capture-11');
            assert.equal(Number((await row(11)).manual_retry_safe_history), 0);
            await clear();
        });

        await t.test('the granted sixth attempt remains final after another known refusal', async () => {
            await seed(12, 5);
            await db.query('UPDATE gateway_payment_outbox SET manual_retry_attempt=6 WHERE payment_id=12');
            assert.equal(await deliverNext({ sequelize: db, transport: rejectTransport }), 'failed');
            const exhausted = await row(12);
            assert.equal(Number(exhausted.attempts), 6);
            assert.equal(exhausted.failure_category, 'not_accepted');
            assert.equal(await deliverNext({ sequelize: db, transport: assert.fail }), 'idle');
            await clear();
        });

        await t.test(
            'outbox insert rolls back with transaction',
            async () => {
                await db.query(
                    'INSERT INTO payments (id) VALUES (7)'
                );

                await db.query(
                    'INSERT INTO invoices (id) VALUES (7)'
                );

                await assert.rejects(
                    db.transaction(async transaction => {
                        await db.query(`
                            INSERT INTO gateway_payment_outbox
                                (payment_id, invoice_id)
                            VALUES (7, 7)
                        `, { transaction });

                        throw new Error('Synthetic rollback');
                    }),
                    /Synthetic rollback/
                );

                assert.equal(await row(7), undefined);
            }
        );

        await t.test(
            'migration rollback and reapplication',
            async () => {
                await manualRetryMigration.down(q);
                await deliveryMigration.down(q);
                await migration.down(q);

                const tables = await q.showAllTables();

                assert.ok(!tables.includes(
                    'gateway_payment_outbox'
                ));

                assert.ok(!tables.includes(
                    'gateway_invoice_refund_adjustments'
                ));

                await migration.up(q);

                const [result] = await db.query(`
                    SELECT COUNT(*) AS total
                    FROM gateway_payment_outbox
                `, { type: QueryTypes.SELECT });

                assert.equal(Number(result.total), 0);
            }
        );

    } finally {
        if (db) await db.close();

        if (created) {
            await root.query(
                'DROP DATABASE `' + database + '`'
            );
        }

        await root.close();
    }
});
