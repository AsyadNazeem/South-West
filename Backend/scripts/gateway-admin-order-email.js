'use strict';

const path = require('node:path');
const fs = require('node:fs');

async function main() {
    const root = fs.realpathSync(
        path.resolve(__dirname, '..')
    );

    if (
        root !== '/home/southwes/southwest-backend' ||
        fs.realpathSync(process.cwd()) !== root
    ) {
        throw new Error('ADMIN_OUTBOX_PATH_MISMATCH');
    }

    require('dotenv').config({
        path: path.join(root, '.env'),
        override: true,
        quiet: true
    });

    if (
        process.env.PAYABLE_ADMIN_ORDER_EMAIL_ENABLED !== 'true' ||
        !require('../src/config/payableLiveGate')
            .payableLiveOutboxEnabled() ||
        require('../src/config/sandboxEmailGate')
            .sandboxEmailsDisabled()
    ) {
        console.log('Admin order email worker disabled');
        return;
    }

    const models = require('../src/models');

    try {
        await require('../src/config/payableLiveDatabaseIdentity')
            .verifyPayableLiveDatabaseIdentity(models.sequelize);

        const {
            enqueueAdminOrders,
            deliverNextAdminOrder
        } = require('../src/services/gatewayAdminOrderWorker');

        await enqueueAdminOrders({ models });

        for (let index = 0; index < 5; index++) {
            const result = await deliverNextAdminOrder({ models });

            console.log('Admin order email:', result);

            if (result === 'idle') break;
        }
    } finally {
        await models.sequelize.close();
    }
}

if (require.main === module) {
    main().catch(() => {
        console.error('ADMIN_OUTBOX_RUN_FAILED');
        process.exitCode = 1;
    });
}

module.exports = { main };
