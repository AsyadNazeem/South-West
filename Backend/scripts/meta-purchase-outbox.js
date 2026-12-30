'use strict';

const fs = require('node:fs');
const path = require('node:path');

async function main() {
    const root = fs.realpathSync(path.resolve(__dirname, '..'));
    if (root !== '/home/southwes/southwest-backend' || fs.realpathSync(process.cwd()) !== root) {
        throw new Error('META_CAPI_RELEASE_PATH_MISMATCH');
    }
    require('dotenv').config({ path: path.join(root, '.env'), override: true, quiet: true });
    const { configuration, drain } = require('../src/services/metaPurchase');
    const config = configuration();
    if (!config) return;
    const { sequelize } = require('../src/models');
    try {
        await require('../src/config/payableLiveDatabaseIdentity').verifyPayableLiveDatabaseIdentity(sequelize);
        await drain(sequelize, config);
    } finally {
        await sequelize.close();
    }
}

if (require.main === module) {
    main().catch(() => {
        console.error('[meta-purchase] cron execution failed');
        process.exitCode = 1;
    });
}

module.exports = { main };
