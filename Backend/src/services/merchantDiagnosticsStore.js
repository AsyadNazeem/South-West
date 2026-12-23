'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const {
    classifyProduct,
    summarizeDiagnostics
} = require('./merchantDiagnostics');

const {
    requiresStagingProtection
} = require('../config/stagingEnvironment');

const REFRESH_INTERVAL = 60 * 60 * 1000;
const MAX_BYTES = 20 * 1024 * 1024;

function enabled() {
    return !requiresStagingProtection() &&
        process.env.MERCHANT_DIAGNOSTICS_ENABLED === 'true';
}

async function snapshotPath() {
    const dir = process.env.MERCHANT_DIAGNOSTICS_DIR;

    if (!dir || !path.isAbsolute(dir)) {
        throw new Error('MERCHANT_DIAGNOSTICS_DIR_REQUIRED');
    }

    const stat = await fs.lstat(dir);

    if (!stat.isDirectory() ||
        stat.isSymbolicLink() ||
        (stat.mode & 0o077) !== 0 ||
        stat.uid !== process.getuid() ||
        await fs.realpath(dir) !== path.resolve(dir)) {
        throw new Error('MERCHANT_DIAGNOSTICS_DIR_UNSAFE');
    }

    return path.join(dir, 'diagnostics.json');
}

async function readSnapshot() {
    if (!enabled()) {
        return {
            enabled: false,
            available: false
        };
    }

    const file = await snapshotPath();

    try {
        const stat = await fs.lstat(file);

        if (!stat.isFile() ||
            stat.isSymbolicLink() ||
            stat.uid !== process.getuid() ||
            (stat.mode & 0o077) !== 0 ||
            stat.size > MAX_BYTES) {
            throw new Error('MERCHANT_DIAGNOSTICS_FILE_UNSAFE');
        }

        const data = JSON.parse(
            await fs.readFile(file, 'utf8')
        );

        const checked = Date.parse(data.checkedAt);

        if (data.version !== 1 ||
            !Number.isFinite(checked) ||
            checked > Date.now() ||
            !Array.isArray(data.products) ||
            !data.summary ||
            data.summary.total !== data.products.length) {
            throw new Error('MERCHANT_DIAGNOSTICS_INVALID');
        }

        return {
            enabled: true,
            available: true,
            stale: Date.now() - checked > REFRESH_INTERVAL,
            ...data
        };
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;

        return {
            enabled: true,
            available: false
        };
    }
}

async function refreshDiagnostics({api, config}) {
    if (!enabled() || !config.enabled || config.dryRun) {
        return {outcome: 'disabled'};
    }

    const file = await snapshotPath();
    const previous = await readSnapshot();

    if (previous.available &&
        Date.now() - Date.parse(previous.checkedAt)
            < REFRESH_INTERVAL) {
        return {
            outcome: 'cached',
            checkedAt: previous.checkedAt
        };
    }

    // Do not replace the previous snapshot until every
    // Google API page has been successfully retrieved.
    const products = await api.listProducts();

    const summary = summarizeDiagnostics(products);

    const data = {
        version: 1,
        checkedAt: new Date().toISOString(),
        country: 'LK',
        reportingContext: 'FREE_LISTINGS',
        summary,
        products: products.map(classifyProduct)
    };

    const content = JSON.stringify(data);

    if (Buffer.byteLength(content) > MAX_BYTES) {
        throw new Error('MERCHANT_DIAGNOSTICS_TOO_LARGE');
    }

    const temp = file + '.' + randomUUID() + '.tmp';

    try {
        await fs.writeFile(temp, content, {
            mode: 0o600,
            flag: 'wx'
        });

        await fs.rename(temp, file);
    } finally {
        await fs.rm(temp, {force: true});
    }

    return {
        outcome: 'refreshed',
        checkedAt: data.checkedAt,
        ...summary
    };
}

module.exports = {
    readSnapshot,
    refreshDiagnostics
};
