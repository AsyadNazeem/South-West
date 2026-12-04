// Reject accidental use of a workstation or production database in destructive fixtures.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');

async function verifyDisposableLandingDatabase() {
    const socket = process.env.SW_TEST_DB_SOCKET;
    const datadir = process.env.SW_TEST_DB_DATADIR;
    assert.ok(socket && datadir, 'Explicit disposable socket and datadir required');
    const actualSocket = fs.realpathSync(socket);
    const actualData = fs.realpathSync(datadir);
    const parent = path.dirname(actualSocket);
    assert.equal(path.dirname(parent), fs.realpathSync('/tmp'));
    assert.match(path.basename(parent), /^sw3c\.[A-Za-z0-9]+$|^sw4a\.[A-Za-z0-9]+$/);
    assert.equal(path.dirname(actualData), parent);
    assert.equal(path.basename(actualData), 'data');
    assert.ok(fs.statSync(actualSocket).isSocket());
    const admin = await mysql.createConnection({user:'root',socketPath:actualSocket});
    try {
        const [[identity]] = await admin.query('SELECT @@socket AS socket, @@datadir AS datadir, @@skip_networking AS isolated');
        assert.equal(fs.realpathSync(identity.socket),actualSocket);
        assert.equal(fs.realpathSync(identity.datadir),actualData);
        assert.equal(Number(identity.isolated),1);
        const [rows] = await admin.query('SHOW DATABASES');
        const allowed = new Set(['information_schema','mysql','performance_schema','sys']);
        assert.ok(rows.every(row=>allowed.has(Object.values(row)[0])), 'Unexpected existing database');
    } finally { await admin.end(); }
}
module.exports = {verifyDisposableLandingDatabase};
