'use strict';

// cPanel cron entry point: separate from Passenger's request-driven lifetime.
// No delivery or database access on staging, local, or unconfigured production.
const path = require('node:path');
const fs = require('node:fs');

async function main() {
    const root = fs.realpathSync(path.resolve(__dirname, '..'));
    if (root !== '/home/southwes/southwest-backend' ||
        fs.realpathSync(process.cwd()) !== root) {
        throw new Error('LIVE_OUTBOX_PATH_MISMATCH');
    }
    require('dotenv').config({ path: path.join(root, '.env'), override: true, quiet: true });
    if (!require('../src/config/payableLiveGate').payableLiveOutboxEnabled()) {
        console.log('Paid invoice outbox disabled');
        return;
    }

    const models = require('../src/models');
    try {
        await require('../src/config/payableLiveDatabaseIdentity')
            .verifyPayableLiveDatabaseIdentity(models.sequelize);
        const { deliverNextPaidInvoice } = require('../src/services/gatewayPaymentOutbox');
        const { sendGatewayPaidInvoice } = require('../src/services/emailService');
        const result = await deliverNextPaidInvoice({
            models, transport: sendGatewayPaidInvoice,
            liveOnly: true, deduplicates: false,
            policy: { timeoutMs: 120000 }
        });
        console.log('Paid invoice outbox:', result);
    } finally {
        await models.sequelize.close();
    }
}

if (require.main === module) {
    main().catch(() => {
        console.error('LIVE_OUTBOX_RUN_FAILED');
        process.exitCode = 1;
    });
}

module.exports = { main };
