'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
    loadApprovalQueue,
    selectApprovalEntries
} = require('../services/merchantIdentifierQueue');

function candidate() {
    return {
        variantId: '40',
        offerId: 'sw-v-40',
        approvalStatus: 'pending',
        automaticallyVerified: false,
        evidenceFingerprint: 'a'.repeat(64)
    };
}

function selection() {
    return {
        variantId: '40',
        confirmed: true,
        evidenceFingerprint: 'a'.repeat(64)
    };
}

async function fixture(t, rows = [candidate()]) {
    const temporaryRoot = await fs.realpath(
        os.tmpdir()
    );

    const directory = await fs.mkdtemp(
        path.join(temporaryRoot, 'merchant-queue-')
    );

    t.after(() => fs.rm(directory, {
        recursive: true,
        force: true
    }));

    const filename = path.join(
        directory,
        'queue.json'
    );

    await fs.writeFile(
        filename,
        JSON.stringify(rows),
        {mode: 0o600}
    );

    return filename;
}

test('loads a private approval queue', async t => {
    const filename = await fixture(t);
    const rows = await loadApprovalQueue(filename);

    assert.equal(rows.length, 1);
});

test('rejects relative queue paths', async () => {
    await assert.rejects(
        loadApprovalQueue('queue.json')
    );
});

test('rejects publicly readable queues', async t => {
    const filename = await fixture(t);

    await fs.chmod(filename, 0o644);

    await assert.rejects(
        loadApprovalQueue(filename)
    );
});

test('rejects symbolic link queues', async t => {
    const filename = await fixture(t);
    const link = filename + '.link';

    await fs.symlink(filename, link);

    await assert.rejects(
        loadApprovalQueue(link)
    );
});

test('rejects duplicate queue identities', async t => {
    const filename = await fixture(t, [
        candidate(),
        candidate()
    ]);

    await assert.rejects(
        loadApprovalQueue(filename)
    );
});

test('rejects automatically verified entries', async t => {
    const row = candidate();
    row.automaticallyVerified = true;

    const filename = await fixture(t, [row]);

    await assert.rejects(
        loadApprovalQueue(filename)
    );
});

test('rejects invalid offer identities', async t => {
    const row = candidate();
    row.offerId = 'sw-v-41';

    const filename = await fixture(t, [row]);

    await assert.rejects(
        loadApprovalQueue(filename)
    );
});

test('accepts explicitly confirmed selections', () => {
    const result = selectApprovalEntries(
        [candidate()],
        [selection()]
    );

    assert.equal(result.length, 1);
});

test('rejects unconfirmed selections', () => {
    const selected = selection();
    selected.confirmed = false;

    assert.throws(() =>
        selectApprovalEntries(
            [candidate()],
            [selected]
        )
    );
});

test('rejects outdated evidence fingerprints', () => {
    const selected = selection();
    selected.evidenceFingerprint = 'b'.repeat(64);

    assert.throws(() =>
        selectApprovalEntries(
            [candidate()],
            [selected]
        )
    );
});

test('rejects unknown variant selections', () => {
    const selected = selection();
    selected.variantId = '999';

    assert.throws(() =>
        selectApprovalEntries(
            [candidate()],
            [selected]
        )
    );
});

test('rejects duplicate selections', () => {
    assert.throws(() =>
        selectApprovalEntries(
            [candidate()],
            [selection(), selection()]
        )
    );
});

test('rejects empty selections', () => {
    assert.throws(() =>
        selectApprovalEntries(
            [candidate()],
            []
        )
    );
});

test('rejects oversized selections', () => {
    assert.throws(() =>
        selectApprovalEntries(
            [candidate()],
            Array(51).fill(selection())
        )
    );
});

test('ignores browser-supplied manufacturer overrides', () => {
    const row = {
        ...candidate(),
        proposedMpn: 'SC10610'
    };

    const selected = {
        ...selection(),
        proposedMpn: 'FAKE-MODEL'
    };

    const result = selectApprovalEntries(
        [row],
        [selected]
    );

    assert.equal(
        result[0].proposedMpn,
        'SC10610'
    );
});
