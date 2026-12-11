'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EXPECTED, validateLedger, parseMode, migrationFiles, run, main } = require('../../scripts/staging-migrate');
const directory = path.resolve(__dirname, '../migrations');
const files = migrationFiles(directory);
const baseline = files.filter(name => !EXPECTED.includes(name));

test('verified release files and baseline ledger', () => {
    assert.equal(baseline.length, 155);
    assert.deepEqual(validateLedger(files, baseline), EXPECTED);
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

function mockDb(applied) {
    return {
        queries: [], closed: false,
        async close() { this.closed = true; },
        async query(sql) {
            this.queries.push(sql);
            if (sql.startsWith('SELECT TABLE_NAME')) return [];
            if (sql.startsWith('SELECT c.TABLE_NAME')) return ['orders','payments','invoices'].map(TABLE_NAME => ({TABLE_NAME}));
            assert.match(sql, /^SELECT name FROM SequelizeMeta/);
            return applied.map(name => ({name}));
        }
    };
}
for (const count of [0, 3, 8]) test('inspection with '+count+' gateway entries', async () => {
    const db = mockDb([...baseline, ...EXPECTED.slice(0,count)]);
    await run(db,'inspect',directory,async () => true);
    assert.equal(db.queries.length,count === 0 ? 3 : 1);
    assert.ok(db.closed);
    if (count) await assert.rejects(run(db,'apply',directory,async () => true), /CLEAN_MIGRATION_BASELINE/);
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
    assert.throws(() => validateLedger([...baseline, ...[...EXPECTED].reverse()], baseline), /ORDER_MISMATCH/);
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
test('applies the eight modules and verifies their final ledger', async () => {
    const applied = [...baseline];
    const db = mockDb(applied);
    const query = db.query.bind(db);
    db.query = (sql, options) => {
        if (sql.startsWith('INSERT INTO SequelizeMeta')) applied.push(options.replacements[0]);
        else if (!sql.trimStart().startsWith('CREATE TABLE')) return query(sql);
    };
    db.getQueryInterface = () => ({
        sequelize: db, describeTable: async () => ({}), addColumn: async () => {}
    });
    let checks = 0;
    await run(db,'apply',directory,async () => { checks++; }, require('sequelize').Sequelize);
    assert.deepEqual(applied,[...baseline,...EXPECTED]);
    assert.equal(checks,9);
    assert.ok(db.closed);
});
