'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EXPECTED, AUTHORIZED, RESERVATION_MIGRATION, OUTBOX_MIGRATION, REFUND_REQUEST_MIGRATION, NOTIFICATION_RETRY_MIGRATION, DIRECT_PROVENANCE_MIGRATION, SESSION_MIGRATION, validateLedger, parseMode, migrationFiles, run, main } = require('../../scripts/staging-migrate');
const directory = path.resolve(__dirname, '../migrations');
const files = migrationFiles(directory);
const baseline = files.filter(name => !AUTHORIZED.includes(name));

test('verified release files and baseline ledger', () => {
    assert.equal(baseline.length, 155);
    assert.deepEqual(validateLedger(files, baseline), AUTHORIZED);
});
for (const [label, local, ledger, error] of [
    ['unapplied historical migration', files, baseline.slice(1), /UNEXPECTED_PENDING/],
    ['unexpected pending file', [...files, 'extra.js'], baseline, /UNEXPECTED_PENDING/],
    ['unknown applied migration', files, [...baseline, 'other.js'], /UNKNOWN_APPLIED/],
    ['duplicate entry', files, [...baseline, baseline[0]], /DUPLICATE/],
    ['missing gateway file', files.slice(0,-1), baseline, /EXPECTED_MIGRATION_MISSING/],
    ['out of order progress', files, [...baseline, EXPECTED[1]], /ORDER_MISMATCH/],
    ['incorrect baseline count', files.slice(1), baseline.slice(1), /BASELINE_COUNT/]
]) test(label, () => assert.throws(() => validateLedger(local, ledger), error));

for (const args of [['--rollback'], ['down'], ['--inspect','--apply-staging'], ['--apply']])
    test('rejects ' + args.join(' '), () => assert.throws(() => parseMode(args), /INVALID_MIGRATION_COMMAND/));

test('default is read-only, execution requires exact flag', () => {
    assert.equal(parseMode([]), 'inspect');
    assert.equal(parseMode(['--inspect']), 'inspect');
    assert.equal(parseMode(['--apply-staging']), 'apply');
});
test('local execution stops before connecting', async () => {
    await assert.rejects(main(['--apply-staging']), /ROOT_NOT_AUTHORIZED/);
});

const provenanceType = upgraded => `enum('synthetic_test','payable_sdk_sandbox','legacy_unknown','live_provider'${upgraded ? ",'payable_direct_sandbox'" : ''})`;

function mockDb(applied) {
    return {
        queries: [], closed: false,
        async close() { this.closed = true; },
        async query(sql) {
            this.queries.push(sql);

            if (sql.includes("TABLE_NAME='staging_session_release_started'")) {
                return [];
            }

            if (sql.includes("'provider_session_uid'") &&
                sql.includes('information_schema.COLUMNS')) {
                const upgraded = applied.includes(SESSION_MIGRATION) ||
                    this.queries.some(q =>
                        /ADD COLUMN provider_session_uid/.test(q)
                    );

                return upgraded ? [
                    {
                        COLUMN_NAME: 'provider_session_uid',
                        COLUMN_TYPE: 'varchar(150)',
                        IS_NULLABLE: 'YES'
                    },
                    {
                        COLUMN_NAME: 'provider_status_indicator',
                        COLUMN_TYPE: 'text',
                        IS_NULLABLE: 'YES'
                    }
                ] : [];
            }
            if (sql.includes("ENGINE = 'InnoDB'") && sql.startsWith('SELECT TABLE_NAME')) {
                return applied.includes(RESERVATION_MIGRATION) ? [{ TABLE_NAME: 'order_stock_reservations' }] : [];
            }
            if (sql.includes("TABLE_NAME='gateway_refund_requests'")) {
                return applied.includes(REFUND_REQUEST_MIGRATION) ? [{ TABLE_NAME: 'gateway_refund_requests' }] : [];
            }
            if (sql.startsWith('SELECT TABLE_NAME')) return [];
            if (sql.includes("COLUMN_NAME IN ('manual_retry_attempt','manual_retry_safe_history')")) {
                return applied.includes(NOTIFICATION_RETRY_MIGRATION) ? [
                    { COLUMN_NAME: 'manual_retry_attempt', DATA_TYPE: 'int', IS_NULLABLE: 'YES' },
                    { COLUMN_NAME: 'manual_retry_safe_history', DATA_TYPE: 'tinyint', IS_NULLABLE: 'NO' }
                ] : [];
            }
            if (sql.includes("COLUMN_NAME='provenance'")) {
                const upgraded = this.queries.some(query => /ALTER TABLE gateway_payment_attempts/.test(query) && !query.includes('provider_session_uid')) ||
                    applied.includes(DIRECT_PROVENANCE_MIGRATION);
                return [{ COLUMN_TYPE: provenanceType(upgraded), COLUMN_DEFAULT: 'legacy_unknown', IS_NULLABLE: 'NO' }];
            }
            if (sql.includes('SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE')) {
                return applied.includes(OUTBOX_MIGRATION)
                    ? [['last_attempt_at', 'datetime'], ['failure_category', 'varchar'], ['acceptance_reference', 'varchar']]
                        .map(([COLUMN_NAME, DATA_TYPE]) => ({ COLUMN_NAME, DATA_TYPE, IS_NULLABLE: 'YES' }))
                    : [];
            }
            if (sql.includes("IN ('orders','inventory_stock')")) return ['orders', 'inventory_stock'].map(TABLE_NAME => ({ TABLE_NAME }));
            if (sql.startsWith('SELECT c.TABLE_NAME')) return ['orders','payments','invoices'].map(TABLE_NAME => ({TABLE_NAME}));
            assert.match(sql, /^SELECT name FROM SequelizeMeta/);
            return applied.map(name => ({name}));
        }
    };
}
for (const count of [0, 3, 8, 9, 10, 11, 12, 13, 14]) test('inspection with '+count+' gateway entries', async () => {
    const db = mockDb([...baseline, ...AUTHORIZED.slice(0,count)]);
    await run(db,'inspect',directory,async () => true);
    assert.equal(db.queries.length,count === 14 ? 7 : count === 13 ? 8 : count === 12 ? 7 : [0, 11].includes(count) ? 4 : [8, 10].includes(count) ? 3 : 2);
    assert.ok(db.closed);
    if (count === 3) await assert.rejects(run(db,'apply',directory,async () => true), /CLEAN_MIGRATION_BASELINE/);
});
test('identity failure closes connection before ledger access', async () => {
    const db = mockDb([]);
    await assert.rejects(run(db,'apply',directory,async () => {throw Error('identity mismatch');}), /identity mismatch/);
    assert.ok(db.closed);
    assert.equal(db.queries.length,0);
});
test('guard marker prevents repeating DDL after interruption', async () => {
    const db = mockDb(baseline);
    const readLedger = db.query.bind(db);
    db.query = async sql => {
        if (sql.startsWith('CREATE TABLE staging_gateway_release_started')) throw Error('table exists');
        return readLedger(sql);
    };
    await assert.rejects(run(db,'apply',directory,async () => true), /table exists/);
    assert.ok(db.closed);
});

test('rejects reordered release files', () => {
    assert.throws(() => validateLedger([...baseline, ...[...AUTHORIZED].reverse()], baseline), /ORDER_MISMATCH/);
});
test('inspection detects pre-existing partial DDL and closes the database', async () => {
    const db = mockDb(baseline);
    const query = db.query.bind(db);
    db.query = sql => sql.startsWith('SELECT TABLE_NAME') ? [{ TABLE_NAME: 'gateway_refunds' }] : query(sql);
    await assert.rejects(run(db,'inspect',directory,async () => true), /OBJECTS_ALREADY_EXIST/);
    assert.ok(db.closed);
});
test('rejects incompatible parent schema before creating a marker', async () => {
    const db = mockDb(baseline);
    const query = db.query.bind(db);
    db.query = sql => sql.startsWith('SELECT c.TABLE_NAME') ? [] : query(sql);
    await assert.rejects(run(db,'apply',directory,async () => true), /PARENT_SCHEMA_MISMATCH/);
    assert.ok(db.closed);
});
test('applies the authorized modules and verifies their final ledger', async () => {
    const applied = [...baseline];
    const db = mockDb(applied);
    const query = db.query.bind(db);
    db.query = (sql, options) => {
        if (sql.startsWith('INSERT INTO SequelizeMeta')) applied.push(options.replacements[0]);
        else if (!/^(CREATE TABLE|ALTER TABLE)/.test(sql.trimStart())) return query(sql);
        else db.queries.push(sql);
    };
    db.getQueryInterface = () => ({
        sequelize: db, describeTable: async () => ({}), addColumn: async () => {}
    });
    let checks = 0;
    await run(db,'apply',directory,async () => { checks++; }, require('sequelize').Sequelize);
    assert.deepEqual(applied,[...baseline,...AUTHORIZED]);
    assert.equal(checks, AUTHORIZED.length + 1);
    assert.ok(db.closed);
});

test('reports the reservation and outbox migrations after the original gateway release', () => {
    assert.deepEqual(validateLedger(files, [...baseline, ...EXPECTED]), [RESERVATION_MIGRATION, OUTBOX_MIGRATION, REFUND_REQUEST_MIGRATION, NOTIFICATION_RETRY_MIGRATION, DIRECT_PROVENANCE_MIGRATION, SESSION_MIGRATION]);
    assert.deepEqual(validateLedger(files, [...baseline, ...AUTHORIZED]), []);
});

test('reservation-only apply writes the ledger once and leaves its interruption marker', async () => {
    const applied = [...baseline, ...EXPECTED];
    const db = mockDb(applied);
    const originalQuery = db.query.bind(db);
    const ddl = [];
    db.getQueryInterface = () => ({ sequelize: db, describeTable: async () => ({}) });
    db.query = (sql, options) => {
        if (/^(CREATE TABLE|ALTER TABLE)/.test(sql.trimStart())) {
            ddl.push(sql.trimStart());
            db.queries.push(sql);
            return;
        }
        if (sql.startsWith('INSERT INTO SequelizeMeta')) {
            applied.push(options.replacements[0]);
            return;
        }
        return originalQuery(sql, options);
    };

    await run(db, 'apply', directory, async () => {});
    assert.match(ddl[0], /^CREATE TABLE staging_reservation_release_started/);
    assert.match(ddl[1], /^CREATE TABLE order_stock_reservations/);
    assert.deepEqual(applied, [...baseline, ...AUTHORIZED]);
    await run(db, 'apply', directory, async () => {});
    assert.equal(ddl.length, 7);
});

test('reservation-only apply rejects a table left by unrecorded DDL', async () => {
    const db = mockDb([...baseline, ...EXPECTED]);
    const originalQuery = db.query.bind(db);
    db.query = (sql, options) => sql.startsWith('SELECT TABLE_NAME')
        ? [{ TABLE_NAME: 'order_stock_reservations' }]
        : originalQuery(sql, options);
    await assert.rejects(
        run(db, 'apply', directory, async () => {}),
        /STAGING_RESERVATION_OBJECTS_ALREADY_EXIST/
    );
    assert.ok(db.closed);
});

test('recorded reservation migration with a missing or incompatible table fails inspection', async () => {
    const db = mockDb([...baseline, ...AUTHORIZED]);
    const originalQuery = db.query.bind(db);
    db.query = (sql, options) => sql.startsWith('SELECT TABLE_NAME') ? [] : originalQuery(sql, options);
    await assert.rejects(
        run(db, 'inspect', directory, async () => {}),
        /STAGING_RESERVATION_TABLE_MISMATCH/
    );
    assert.ok(db.closed);
});

test('reservation-only apply stops before DDL with an incompatible inventory foreign key parent', async () => {
    const db = mockDb([...baseline, ...EXPECTED]);
    const originalQuery = db.query.bind(db);
    db.query = (sql, options) => sql.includes("IN ('orders','inventory_stock')")
        ? [{ TABLE_NAME: 'orders' }]
        : originalQuery(sql, options);
    await assert.rejects(
        run(db, 'apply', directory, async () => {}),
        /STAGING_RESERVATION_PARENT_SCHEMA_MISMATCH/
    );
    assert.ok(db.queries.every(sql => !sql.startsWith('CREATE TABLE')));
});

test('outbox-only release verifies the additive schema and records one ledger entry', async () => {
    const applied = [...baseline, ...AUTHORIZED.slice(0, -5)];
    const db = mockDb(applied);
    const query = db.query.bind(db);
    db.getQueryInterface = () => ({ sequelize: db, describeTable: async () => ({}) });
    db.query = (sql, options) => {
        if (/^(CREATE TABLE|ALTER TABLE)/.test(sql.trimStart())) {
            db.queries.push(sql);
            return;
        }
        if (sql.startsWith('INSERT INTO SequelizeMeta')) return applied.push(options.replacements[0]);
        return query(sql, options);
    };
    await run(db, 'apply', directory, async () => {});
    assert.deepEqual(applied, [...baseline, ...AUTHORIZED]);
    assert.equal(db.queries.filter(sql => sql.startsWith('ALTER TABLE gateway_payment_outbox')).length, 2);
    assert.equal(db.queries.filter(sql => sql.startsWith('CREATE TABLE staging_outbox_release_started')).length, 1);
});

test('recorded outbox migration without the metadata fails staging inspection', async () => {
    const db = mockDb([...baseline, ...AUTHORIZED]);
    const query = db.query.bind(db);
    db.query = sql => sql.includes('SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE') ? [] : query(sql);
    await assert.rejects(run(db, 'inspect', directory, async () => {}), /STAGING_OUTBOX_METADATA_MISMATCH/);
    assert.ok(db.closed);
});

test('refund workflow can upgrade a complete prior ledger independently', async () => {
    const applied = [...baseline, ...AUTHORIZED.slice(0, -4)];
    const db = mockDb(applied);
    const query = db.query.bind(db);
    db.getQueryInterface = () => ({ sequelize: db, describeTable: async () => ({}) });
    db.query = (sql, options) => {
        if (/^(CREATE TABLE|ALTER TABLE)/.test(sql.trimStart())) {
            db.queries.push(sql);
            return;
        }
        if (sql.startsWith('INSERT INTO SequelizeMeta')) return applied.push(options.replacements[0]);
        return query(sql, options);
    };
    await run(db, 'apply', directory, async () => {});
    assert.deepEqual(applied, [...baseline, ...AUTHORIZED]);
    assert.equal(db.queries.filter(sql => sql.startsWith('CREATE TABLE staging_refund_request_release_started')).length, 1);
    assert.equal(db.queries.filter(sql => sql.startsWith('CREATE TABLE gateway_refund_requests')).length, 1);
});

test('the Direct-only release verifies the previous and upgraded schema and records one migration', async () => {
    const applied = [...baseline, ...AUTHORIZED.slice(0, -2)];
    const db = mockDb(applied);
    const query = db.query.bind(db);
    db.getQueryInterface = () => ({ sequelize: db, describeTable: async () => ({}) });
    db.query = (sql, options) => {
        if (/^(CREATE TABLE|ALTER TABLE)/.test(sql.trimStart())) return db.queries.push(sql);
        if (sql.startsWith('INSERT INTO SequelizeMeta')) return applied.push(options.replacements[0]);
        return query(sql);
    };
    await run(db, 'apply', directory, async () => true);
    assert.deepEqual(applied, [...baseline, ...AUTHORIZED]);
    assert.equal(db.queries.filter(sql => sql.startsWith('CREATE TABLE staging_direct_provenance_release_started')).length, 1);
    assert.equal(db.queries.filter(sql => /ALTER TABLE gateway_payment_attempts/.test(sql) && !sql.includes('provider_session_uid')).length, 1);
});

test('Direct migration inspection blocks interrupted or incompatible schemas', async () => {
    for (const recorded of [false, true]) {
        const applied = [...baseline, ...AUTHORIZED.slice(0, recorded ? undefined : -2)];
        const db = mockDb(applied);
        const query = db.query.bind(db);
        db.query = sql => sql.includes("COLUMN_NAME='provenance'")
            ? [{ COLUMN_TYPE: provenanceType(true), COLUMN_DEFAULT: 'wrong', IS_NULLABLE: 'YES' }]
            : query(sql);
        await assert.rejects(run(db, 'inspect', directory, async () => true), /STAGING_DIRECT_PROVENANCE_COLUMN_MISMATCH/);
    }
    const db = mockDb([...baseline, ...AUTHORIZED.slice(0, -2)]);
    const query = db.query.bind(db);
    db.query = sql => sql.includes("TABLE_NAME='staging_direct_provenance_release_started'")
        ? [{ TABLE_NAME: 'staging_direct_provenance_release_started' }] : query(sql);
    await assert.rejects(run(db, 'inspect', directory, async () => true), /STAGING_DIRECT_PROVENANCE_RELEASE_INTERRUPTED/);
});

test('a failed Direct schema change is never recorded in the ledger', async () => {
    const applied = [...baseline, ...AUTHORIZED.slice(0, -2)];
    const db = mockDb(applied);
    const query = db.query.bind(db);
    db.getQueryInterface = () => ({ sequelize: db, describeTable: async () => ({}) });
    db.query = (sql, options) => {
        if (/^(CREATE TABLE|ALTER TABLE)/.test(sql.trimStart())) return;
        if (sql.startsWith('INSERT INTO SequelizeMeta')) return applied.push(options.replacements[0]);
        return query(sql);
    };
    await assert.rejects(run(db, 'apply', directory, async () => true), /STAGING_DIRECT_PROVENANCE_COLUMN_MISMATCH/);
    assert.ok(!applied.includes(DIRECT_PROVENANCE_MIGRATION));
});


test('session migration rejects interrupted releases', async () => {
    const db = mockDb([...baseline, ...AUTHORIZED.slice(0, -1)]);
    const query = db.query.bind(db);

    db.query = sql =>
        sql.includes("TABLE_NAME='staging_session_release_started'")
            ? [{ TABLE_NAME: 'staging_session_release_started' }]
            : query(sql);

    await assert.rejects(
        run(db, 'inspect', directory, async () => true),
        /STAGING_SESSION_RELEASE_INTERRUPTED/
    );
});

test('session migration rejects unrecorded existing columns', async () => {
    const db = mockDb([...baseline, ...AUTHORIZED.slice(0, -1)]);
    const query = db.query.bind(db);

    db.query = sql =>
        sql.includes("'provider_session_uid'") &&
        sql.includes('information_schema.COLUMNS')
            ? [{
                COLUMN_NAME: 'provider_session_uid',
                COLUMN_TYPE: 'varchar(150)',
                IS_NULLABLE: 'YES'
            }]
            : query(sql);

    await assert.rejects(
        run(db, 'inspect', directory, async () => true),
        /STAGING_SESSION_OBJECTS_ALREADY_EXIST/
    );
});

test('recorded session migration requires compatible columns', async () => {
    const db = mockDb([...baseline, ...AUTHORIZED]);
    const query = db.query.bind(db);

    db.query = sql =>
        sql.includes("'provider_session_uid'") &&
        sql.includes('information_schema.COLUMNS')
            ? []
            : query(sql);

    await assert.rejects(
        run(db, 'inspect', directory, async () => true),
        /STAGING_SESSION_SCHEMA_MISMATCH/
    );
});
