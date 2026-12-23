'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_BYTES = 1024 * 1024;
const MAX_ENTRIES = 500;

async function loadApprovalQueue(
    filename = process.env.MERCHANT_IDENTIFIER_QUEUE_FILE
) {
    if (
        typeof filename !== 'string' ||
        !path.isAbsolute(filename)
    ) {
        throw new Error('Identifier queue is not configured');
    }

    const real = await fs.realpath(filename);

    if (real !== filename) {
        throw new Error('Invalid identifier queue path');
    }

    const stat = await fs.lstat(filename);

    if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.size < 1 ||
        stat.size > MAX_BYTES ||
        (stat.mode & 0o077) !== 0 ||
        (
            typeof process.getuid === 'function' &&
            stat.uid !== process.getuid()
        )
    ) {
        throw new Error('Unsafe identifier queue file');
    }

    const rows = JSON.parse(
        await fs.readFile(filename, 'utf8')
    );

    if (
        !Array.isArray(rows) ||
        rows.length > MAX_ENTRIES
    ) {
        throw new Error('Invalid identifier queue');
    }

    const ids = new Set();

    for (const row of rows) {
        if (!row || typeof row !== 'object') {
            throw new Error('Invalid queue entry');
        }

        const id = String(row.variantId || '');

        if (
            !/^[1-9]\d{0,19}$/.test(id) ||
            row.offerId !== 'sw-v-' + id ||
            ids.has(id) ||
            row.approvalStatus !== 'pending' ||
            row.automaticallyVerified !== false ||
            !/^[a-f0-9]{64}$/.test(
                row.evidenceFingerprint || ''
            )
        ) {
            throw new Error('Invalid queue entry');
        }

        ids.add(id);
    }

    return rows;
}

function selectApprovalEntries(queue, selections) {
    if (
        !Array.isArray(selections) ||
        selections.length < 1 ||
        selections.length > 50
    ) {
        throw new Error('Invalid approval selection');
    }

    const byId = new Map(
        queue.map(row => [
            String(row.variantId),
            row
        ])
    );

    const selected = new Set();

    return selections.map(selection => {
        const id = String(selection?.variantId || '');
        const row = byId.get(id);

        if (
            !row ||
            selected.has(id) ||
            selection.confirmed !== true ||
            selection.evidenceFingerprint !==
                row.evidenceFingerprint
        ) {
            throw new Error(
                'Invalid or outdated approval selection'
            );
        }

        selected.add(id);

        return row;
    });
}

module.exports = {
    loadApprovalQueue,
    selectApprovalEntries
};
