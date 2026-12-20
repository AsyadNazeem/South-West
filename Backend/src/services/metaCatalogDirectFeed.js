'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_AGE_MS = 45 * 60 * 1000;
const MAX_BYTES = 32 * 1024 * 1024;

function sha256(data) {
    return crypto.createHash('sha256')
        .update(data)
        .digest('hex');
}

function colomboTimestamp(milliseconds) {
    const formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Colombo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    });

    const parts = Object.fromEntries(
        formatter.formatToParts(new Date(milliseconds))
            .map(part => [part.type, part.value])
    );

    return [
        parts.year,
        parts.month,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second
    ].join('');
}

function buildAccessConfig(deadline) {
    if (!/^\d{14}$/.test(deadline)) {
        throw new Error('Invalid catalog expiry');
    }

    return [
        '# SOUTHWEST_MANAGED_META_FEED_V1',
        '# EXPIRY=' + deadline,
        'PassengerEnabled off',
        'Options -Indexes',
        'AddType text/csv .csv',
        'RewriteEngine On',
        'RewriteCond %{TIME} !^[0-9]{14}$ [OR]',
        'RewriteCond %{TIME} >' + deadline,
        'RewriteRule ^ - [R=503,L]',
        'RewriteRule !^products\\.csv$ - [R=404,L]',
        '<IfModule mod_headers.c>',
        'Header always set Cache-Control "no-store, no-cache, must-revalidate, max-age=0"',
        'Header always set X-Content-Type-Options "nosniff"',
        '</IfModule>',
        ''
    ].join('\n');
}

async function inspect(target) {
    try {
        return await fs.lstat(target);
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

async function atomicWrite(destination, data) {
    const temporary = path.join(
        path.dirname(destination),
        '.meta-feed-' + crypto.randomUUID() + '.tmp'
    );

    let handle;

    try {
        handle = await fs.open(temporary, 'wx', 0o600);

        await handle.writeFile(data);
        await handle.chmod(0o644);
        await handle.sync();
        await handle.close();

        handle = null;

        await fs.rename(temporary, destination);

    } finally {
        if (handle) await handle.close();

        await fs.unlink(temporary).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        });
    }
}

async function publishDirectMetaCatalogFeed({
    source,
    directory,
    expectedSha256
}) {
    if (!path.isAbsolute(source) ||
        !path.isAbsolute(directory)) {
        throw new Error('Absolute catalog paths required');
    }

    if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
        throw new Error('Invalid expected checksum');
    }

    if (await fs.realpath(source) !== source) {
        throw new Error('Unsafe catalog source');
    }

    const handle = await fs.open(
        source,
        constants.O_RDONLY | constants.O_NOFOLLOW
    );

    let data;
    let stat;

    try {
        stat = await handle.stat();

        if (!stat.isFile() ||
            stat.size <= 0 ||
            stat.size > MAX_BYTES) {
            throw new Error('Invalid catalog source file');
        }

        data = await handle.readFile();

        if (data.length !== stat.size ||
            sha256(data) !== expectedSha256) {
            throw new Error('Catalog checksum mismatch');
        }

    } finally {
        await handle.close();
    }

    const now = Date.now();

    if (stat.mtimeMs > now + 1000 ||
        now - stat.mtimeMs >= MAX_AGE_MS) {
        throw new Error('Catalog source is stale');
    }

    const deadline = colomboTimestamp(
        Math.min(stat.mtimeMs, now) + MAX_AGE_MS - 1000
    );

    const parent = path.dirname(directory);

    if (await fs.realpath(parent) !== parent) {
        throw new Error('Unsafe public catalog parent');
    }

    let directoryStat = await inspect(directory);

    if (!directoryStat) {
        await fs.mkdir(directory, { mode: 0o700 });
        directoryStat = await fs.lstat(directory);
    }

    if (!directoryStat.isDirectory() ||
        directoryStat.isSymbolicLink() ||
        await fs.realpath(directory) !== directory) {
        throw new Error('Unsafe public catalog directory');
    }

    const config = path.join(directory, '.htaccess');
    const destination = path.join(directory, 'products.csv');

    const configStat = await inspect(config);
    const destinationStat = await inspect(destination);

    if (destinationStat &&
        (!destinationStat.isFile() ||
         destinationStat.isSymbolicLink())) {
        throw new Error('Unsafe public catalog destination');
    }

    if (configStat) {
        if (!configStat.isFile() ||
            configStat.isSymbolicLink()) {
            throw new Error('Unsafe catalog access config');
        }

        const existing = await fs.readFile(config, 'utf8');

        const match = existing.match(
            /^# EXPIRY=(\d{14})$/m
        );

        if (!match ||
            existing !== buildAccessConfig(match[1])) {
            throw new Error('Unmanaged catalog access config');
        }

        if (match[1] > deadline) {
            throw new Error('Older catalog publication rejected');
        }

    } else {
        const entries = await fs.readdir(directory);

        if (entries.length) {
            throw new Error('Unmanaged public directory');
        }

        // Fail closed before the first CSV is published.
        await atomicWrite(
            config,
            buildAccessConfig('19700101000000')
        );
    }

    await fs.chmod(directory, 0o755);

    // Existing expiry remains in force until the new CSV is ready.
    await atomicWrite(destination, data);

    // Extend expiry only after the new file is installed.
    await atomicWrite(config, buildAccessConfig(deadline));

    return {
        bytes: data.length,
        sha256: expectedSha256,
        deadline,
        destination
    };
}

module.exports = {
    MAX_AGE_MS,
    colomboTimestamp,
    buildAccessConfig,
    publishDirectMetaCatalogFeed
};
