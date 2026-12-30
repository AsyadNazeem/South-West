'use strict';

const {
    requiresStagingProtection
} = require('./stagingEnvironment');

function productionDatabaseConfigured(env = process.env) {
    return !requiresStagingProtection(env) &&
        env.NODE_ENV === 'production' &&
        (!env.APP_ENV || env.APP_ENV === 'production') &&
        env.DB_HOST === 'localhost' &&
        env.DB_PORT === '3306' &&
        env.DB_NAME === 'southwes_prod' &&
        env.DB_USER === 'southwes_app' &&
        env.PAYABLE_TEST_ACTUAL_SETTLEMENT !== 'true' &&
        env.PAYABLE_TEST_DIRECT_SETTLEMENT !== 'true';
}

async function verifyPayableLiveDatabaseIdentity(
    sequelize,
    env = process.env,
    transaction
) {
    if (!productionDatabaseConfigured(env)) {
        throw new Error('LIVE_DATABASE_CONFIGURATION_MISMATCH');
    }

    if (transaction !== undefined &&
        (!transaction || transaction.finished || transaction.sequelize !== sequelize)) {
        throw new Error('LIVE_DATABASE_TRANSACTION_MISMATCH');
    }

    const [rows] = await sequelize.query(
        `SELECT DATABASE() AS database_name,
                CURRENT_USER() AS authenticated_user,
                @@port AS server_port,
                @@skip_networking AS isolated`,
        { transaction, logging: false }
    );

    if (
        !Array.isArray(rows) ||
        rows.length !== 1 ||
        rows[0].database_name !== 'southwes_prod' ||
        rows[0].authenticated_user !== 'southwes_app@localhost' ||
        Number(rows[0].server_port) !== 3306 ||
        rows[0].isolated == null ||
        (rows[0].isolated !== 0 && rows[0].isolated !== '0')
    ) {
        throw new Error('LIVE_DATABASE_IDENTITY_MISMATCH');
    }

    return true;
}

module.exports = {
    productionDatabaseConfigured,
    verifyPayableLiveDatabaseIdentity
};
