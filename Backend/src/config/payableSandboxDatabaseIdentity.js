'use strict';

async function verifySandboxDatabaseIdentity(sequelize, env = process.env) {
    if (require('./stagingEnvironment').requiresStagingProtection(env)) {
        const { payableStagingSdkEnabled } =
            require('./payableStagingSdkGate');

        if (!payableStagingSdkEnabled(env) ||
            env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED !== 'true') {
            throw new Error('PAYABLE_SANDBOX_DATABASE_NOT_AUTHORIZED');
        }

        const { verifyStagingDatabaseIdentity } =
            require('./stagingDatabaseIdentity');

        return verifyStagingDatabaseIdentity(sequelize, env);
    }
    const options = sequelize?.options;
    const host = String(options?.host || '').toLowerCase();
    const port = Number(options?.port || 3306);
    const database = options?.database;
    if (env.NODE_ENV !== 'development' || env.PAYABLE_ENVIRONMENT !== 'sandbox' ||
        env.PAYABLE_LIVE_ENABLED === 'true' || env.PAYABLE_SANDBOX_CHECKOUT_ENABLED !== 'true' ||
        env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED !== 'true' || env.SANDBOX_DISABLE_EMAILS !== 'true' ||
        !['127.0.0.1', 'localhost'].includes(host) || port !== 3306 || database !== 'south_west') {
        throw new Error('PAYABLE_SANDBOX_DATABASE_NOT_AUTHORIZED');
    }
    const [identity] = await sequelize.query(
        'SELECT DATABASE() AS database_name, @@port AS server_port, @@skip_networking AS skip_networking',
        { type: require('sequelize').QueryTypes.SELECT, logging: false }
    );
    if (identity.database_name !== 'south_west' || Number(identity.server_port) !== 3306 ||
        Number(identity.skip_networking) === 1) {
        throw new Error('PAYABLE_SANDBOX_DATABASE_IDENTITY_MISMATCH');
    }
    return true;
}

module.exports = { verifySandboxDatabaseIdentity };
