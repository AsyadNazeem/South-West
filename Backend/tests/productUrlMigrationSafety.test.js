'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Sequelize, DataTypes } = require('sequelize');

const migration = require(
    '../src/migrations/20261204120000-create-product-url-history'
);

const path = require('node:path');
const fs = require('node:fs');

const socketPath = process.env.SW_TEST_DB_SOCKET;
const expectedDataDir = process.env.SW_TEST_DB_DATADIR;

if (!socketPath || !expectedDataDir) {
    test(
        'product URL migration safety requires an isolated SQL fixture',
        { skip: 'Private socket and data directory are required' },
        () => {}
    );
    return;
}

assert.ok(path.isAbsolute(socketPath));
assert.ok(path.isAbsolute(expectedDataDir));
assert.ok(fs.statSync(socketPath).isSocket());

const privateRoot = fs.realpathSync(
    path.dirname(socketPath)
);

const privateData = fs.realpathSync(
    expectedDataDir
);

assert.ok(
    privateData.startsWith(privateRoot + path.sep),
    'Database directory must be inside the private fixture root'
);

assert.ok(
    /^sw3c[.-]/.test(path.basename(privateRoot)),
    'Database must use a dedicated Phase 3C fixture root'
);

const connect = database => new Sequelize(
    database,
    'root',
    '',
    {
        dialect: 'mysql',
        logging: false,
        dialectOptions: { socketPath }
    }
);

const tables = [
    'product_url_history',
    'product_url_retirements',
    'product_url_lifecycle_lock'
];

async function fixture(callback) {
    const admin = connect('mysql');

    const name = 'sw_migration_' +
        randomUUID().replaceAll('-', '');

    let db;

    let created = false;

    try {
        const [settings] = await admin.query(`
            SELECT @@datadir AS datadir,
                   @@socket AS socket,
                   @@skip_networking AS networking
        `);

        assert.equal(settings.length, 1);

        assert.equal(
            fs.realpathSync(settings[0].datadir),
            privateData
        );

        assert.equal(
            fs.realpathSync(settings[0].socket),
            fs.realpathSync(socketPath)
        );

        assert.equal(
            Number(settings[0].networking),
            1,
            'Database networking must be disabled'
        );

        const [databases] = await admin.query('SHOW DATABASES');

        const systemDatabases = new Set([
            'information_schema',
            'mysql',
            'performance_schema',
            'sys'
        ]);

        for (const row of databases) {
            assert.ok(
                systemDatabases.has(Object.values(row)[0]),
                'Unexpected database in private fixture'
            );
        }

        await admin.query('CREATE DATABASE `' + name + '`');
        created = true;

        db = connect(name);

        await db.query(`
            CREATE TABLE items (
                id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
                public_id CHAR(36) NOT NULL UNIQUE,
                slug VARCHAR(191) NOT NULL,
                item_name VARCHAR(255) NOT NULL,
                is_active TINYINT NOT NULL DEFAULT 1
            ) ENGINE=InnoDB
        `);

        const ids = [
            randomUUID(),
            randomUUID(),
            randomUUID()
        ];

        for (let n = 0; n < ids.length; n++) {
            await db.query(`
                INSERT INTO items
                    (public_id, slug, item_name, is_active)
                VALUES (:id, :slug, :name, :active)
            `, {
                replacements: {
                    id: ids[n],
                    slug: 'product-' + n,
                    name: 'Product ' + n,
                    active: n === 2 ? 0 : 1
                }
            });
        }

        await callback(
            db,
            db.getQueryInterface(),
            ids
        );

    } finally {
        if (db) await db.close();

        try {
            if (created) {
                await admin.query(
                    'DROP DATABASE IF EXISTS `' + name + '`'
                );
            }
        } finally {
            await admin.close();
        }
    }
}

async function rows(db, sql) {
    const [result] = await db.query(sql);
    return result;
}

async function history(db) {
    return rows(db, `
        SELECT public_id, slug, created_at
        FROM product_url_history
        ORDER BY public_id, slug
    `);
}

test('Fresh migration preserves all products', async () => {
    await fixture(async (db, q) => {
        const before = await rows(
            db,
            'SELECT * FROM items ORDER BY id'
        );

        await migration.up(q, DataTypes);

        assert.deepEqual(
            await rows(db, 'SELECT * FROM items ORDER BY id'),
            before
        );

        const records = await history(db);

        assert.equal(records.length, 3);

        for (const item of before) {
            assert.ok(records.some(row =>
                row.public_id === item.public_id &&
                row.slug === item.slug
            ));
        }

        for (const table of tables) {
            assert.ok((await q.showAllTables()).includes(table));
        }
    });
});

test('Repeated migration preserves history and timestamps', async () => {
    await fixture(async (db, q, ids) => {
        await migration.up(q, DataTypes);

        await db.query(`
            INSERT INTO product_url_history
                (public_id, slug, created_at)
            VALUES (:id, 'historical-slug', '2020-01-01 00:00:00')
        `, {
            replacements: { id: ids[0] }
        });

        const before = await history(db);

        await new Promise(resolve => setTimeout(resolve, 1100));

        await migration.up(q, DataTypes);
        await migration.up(q, DataTypes);

        assert.deepEqual(await history(db), before);
    });
});

test('All lifecycle tables use InnoDB', async () => {
    await fixture(async (db, q) => {
        await migration.up(q, DataTypes);

        const metadata = await rows(db, `
            SELECT TABLE_NAME AS name, ENGINE AS engine
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME IN (
                  'product_url_history',
                  'product_url_retirements',
                  'product_url_lifecycle_lock'
              )
        `);

        assert.equal(metadata.length, 3);

        for (const row of metadata) {
            assert.equal(row.engine.toUpperCase(), 'INNODB');
        }
    });
});

test('Slug collation preserves case-sensitive history', async () => {
    await fixture(async (db, q, ids) => {
        await migration.up(q, DataTypes);

        const metadata = await rows(db, `
            SELECT COLLATION_NAME AS collation
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'product_url_history'
              AND COLUMN_NAME = 'slug'
        `);

        assert.equal(metadata.length, 1);
        assert.match(metadata[0].collation, /_bin$/i);

        await db.query(`
            INSERT INTO product_url_history
                (public_id, slug, created_at)
            VALUES
                (:id, 'Case-Test', CURRENT_TIMESTAMP),
                (:id, 'case-test', CURRENT_TIMESTAMP)
        `, {
            replacements: { id: ids[0] }
        });

        assert.equal((await history(db)).length, 5);
    });
});

test('Primary keys and replacement index are correct', async () => {
    await fixture(async (db, q) => {
        await migration.up(q, DataTypes);

        const expected = {
            product_url_history: ['public_id', 'slug'],
            product_url_retirements: ['public_id'],
            product_url_lifecycle_lock: ['id']
        };

        for (const table of tables) {
            const indexes = await q.showIndex(table);

            const primary = indexes.find(
                index => index.name === 'PRIMARY'
            );

            assert.ok(primary);
            assert.equal(primary.unique, true);

            assert.deepEqual(
                primary.fields.map(field => field.attribute),
                expected[table]
            );
        }

        const indexes = await q.showIndex(
            'product_url_retirements'
        );

        const replacement = indexes.find(index =>
            index.name === 'idx_product_url_replacement'
        );

        assert.ok(replacement);
        assert.equal(replacement.unique, false);

        assert.deepEqual(
            replacement.fields.map(field => field.attribute),
            ['replacement_public_id']
        );
    });
});

test('Interrupted table creation can resume', async () => {
    await fixture(async (db, q) => {
        const original = q.createTable;

        q.createTable = async function(name, ...args) {
            if (name === 'product_url_retirements') {
                throw new Error('Injected DDL interruption');
            }

            return original.call(this, name, ...args);
        };

        try {
            await assert.rejects(
                migration.up(q, DataTypes),
                /Injected DDL interruption/
            );
        } finally {
            q.createTable = original;
        }

        const existing = await q.showAllTables();

        assert.ok(existing.includes('product_url_history'));
        assert.ok(!existing.includes('product_url_retirements'));

        await migration.up(q, DataTypes);

        assert.equal((await history(db)).length, 3);

        for (const table of tables) {
            assert.ok((await q.showAllTables()).includes(table));
        }
    });
});

test('Incompatible existing table is rejected', async () => {
    await fixture(async (db, q) => {
        await db.query(`
            CREATE TABLE product_url_history (
                invalid_column INT PRIMARY KEY
            ) ENGINE=InnoDB
        `);

        await assert.rejects(
            migration.up(q, DataTypes),
            /Unexpected column count|Missing column/
        );

        const description = await q.describeTable(
            'product_url_history'
        );

        assert.deepEqual(
            Object.keys(description),
            ['invalid_column']
        );
    });
});

test('Incorrect replacement index is rejected', async () => {
    await fixture(async (db, q) => {
        await migration.up(q, DataTypes);

        await q.removeIndex(
            'product_url_retirements',
            'idx_product_url_replacement'
        );

        await q.addIndex(
            'product_url_retirements',
            ['retired_by'],
            { name: 'idx_product_url_replacement' }
        );

        await assert.rejects(
            migration.up(q, DataTypes),
            /Invalid product replacement index/
        );
    });
});

test('Missing replacement index is restored', async () => {
    await fixture(async (db, q) => {
        await migration.up(q, DataTypes);

        await q.removeIndex(
            'product_url_retirements',
            'idx_product_url_replacement'
        );

        await migration.up(q, DataTypes);

        const indexes = await q.showIndex(
            'product_url_retirements'
        );

        assert.ok(indexes.some(index =>
            index.name === 'idx_product_url_replacement' &&
            index.fields[0].attribute === 'replacement_public_id'
        ));
    });
});

test('Invalid lifecycle lock contents are rejected', async () => {
    await fixture(async (db, q) => {
        await migration.up(q, DataTypes);

        const before = await history(db);

        await db.query(`
            INSERT INTO product_url_lifecycle_lock (id)
            VALUES (2)
        `);

        await assert.rejects(
            migration.up(q, DataTypes),
            /Invalid lifecycle lock contents/
        );

        assert.deepEqual(await history(db), before);
    });
});

test('Backfill SQL failure rolls back transactional writes', async () => {
    await fixture(async (db, q) => {
        await migration.up(q, DataTypes);

        // Disposable fixture only.
        await db.query('DELETE FROM product_url_history');
        await db.query('DELETE FROM product_url_lifecycle_lock');

        const original = db.query;

        db.query = async function(sql, options) {
            if (
                typeof sql === 'string' &&
                /INSERT INTO product_url_history/i.test(sql)
            ) {
                await original.call(this, sql, options);
                throw new Error('Injected backfill failure');
            }

            return original.call(this, sql, options);
        };

        try {
            await assert.rejects(
                migration.up(q, DataTypes),
                /Injected backfill failure/
            );
        } finally {
            db.query = original;
        }

        assert.equal((await history(db)).length, 0);

        assert.equal(
            (await rows(
                db,
                'SELECT id FROM product_url_lifecycle_lock'
            )).length,
            0
        );

        await migration.up(q, DataTypes);

        assert.equal((await history(db)).length, 3);
    });
});

test('Automatic rollback preserves history and retirements', async () => {
    await fixture(async (db, q, ids) => {
        await migration.up(q, DataTypes);

        await db.query(`
            INSERT INTO product_url_retirements
                (public_id, replacement_public_id,
                 retired_by, retired_at)
            VALUES (:source, :target, 1, CURRENT_TIMESTAMP)
        `, {
            replacements: {
                source: ids[0],
                target: ids[1]
            }
        });

        const beforeHistory = await history(db);

        const beforeRetirements = await rows(
            db,
            'SELECT * FROM product_url_retirements'
        );

        await assert.rejects(
            migration.down(q),
            /Automatic rollback is disabled/
        );

        assert.deepEqual(await history(db), beforeHistory);

        assert.deepEqual(
            await rows(db, 'SELECT * FROM product_url_retirements'),
            beforeRetirements
        );

        for (const table of tables) {
            assert.ok((await q.showAllTables()).includes(table));
        }
    });
});


test('Backfill verification failure rolls back all writes', async () => {
    await fixture(async (db, q) => {
        await migration.up(q, DataTypes);

        // Disposable fixture only.
        await db.query('DELETE FROM product_url_history');
        await db.query('DELETE FROM product_url_lifecycle_lock');

        const original = db.query;
        let verificationReached = false;

        db.query = async function(sql, options) {
            if (
                typeof sql === 'string' &&
                /SELECT COUNT\(\*\) AS missing/i.test(sql)
            ) {
                verificationReached = true;

                assert.ok(
                    options && options.transaction,
                    'Verification must use the backfill transaction'
                );

                // Simulate an incomplete backfill result.
                return [[{ missing: 1 }], {}];
            }

            return original.call(this, sql, options);
        };

        try {
            await assert.rejects(
                migration.up(q, DataTypes),
                /Incomplete product URL backfill/
            );
        } finally {
            db.query = original;
        }

        assert.equal(verificationReached, true);

        assert.equal(
            (await history(db)).length,
            0
        );

        assert.equal(
            (await rows(
                db,
                'SELECT id FROM product_url_lifecycle_lock'
            )).length,
            0
        );

        // Verify that the interrupted migration can resume.
        await migration.up(q, DataTypes);

        assert.equal(
            (await history(db)).length,
            3
        );

        const locks = await rows(
            db,
            'SELECT id FROM product_url_lifecycle_lock'
        );

        assert.equal(locks.length, 1);
        assert.equal(Number(locks[0].id), 1);
    });
});
