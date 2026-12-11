'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Sequelize, QueryTypes } = require('sequelize');

const migration = require(
    '../migrations/20261211010000-create-gateway-invoice-records'
);

const {
    deliverNext,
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

        const rejectTransport = async () => {
            throw new Error('Synthetic transport failure');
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
                };

                assert.equal(await deliverNext({
                    sequelize: db, transport
                }), 'sent');

                assert.equal((await row(1)).status, 'sent');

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
                }), 'idle');

                const result = await row(3);

                assert.equal(result.status, 'failed');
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
                    sequelize: db,
                    transport: async payload => {
                        assert.equal(
                            payload.idempotencyKey,
                            'gateway-payment-confirmed:5'
                        );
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
                        sequelize: db,
                        transport: async () => {}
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
