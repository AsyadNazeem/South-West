'use strict';

const fs = require('node:fs/promises');

async function acquireCatalogLock(lock) {
    try {
        await fs.mkdir(lock, { mode: 0o700 });
    } catch (error) {
        if (error.code === 'EEXIST') throw new Error('PUBLISHER_LOCK_UNAVAILABLE');
        throw error;
    }
    return () => fs.rmdir(lock);
}

module.exports = { acquireCatalogLock };
