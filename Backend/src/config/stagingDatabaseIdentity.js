'use strict';

const {
    STAGING_IDENTITY,
    assertStagingConfiguration
} = require('./stagingEnvironment');

async function verifyStagingDatabaseIdentity(
    sequelize,
    env = process.env,
    transaction
) {
    assertStagingConfiguration(env);

    const options = sequelize?.options;
    const config = sequelize?.config;

    if (
        (transaction !== undefined && (!transaction || transaction.finished || transaction.sequelize !== sequelize)) ||
        !options ||
        !config ||
        !STAGING_IDENTITY.hosts.includes(options.host) ||
        !STAGING_IDENTITY.hosts.includes(config.host) ||
        Number(options.port || 3306) !== STAGING_IDENTITY.port ||
        Number(config.port || 3306) !== STAGING_IDENTITY.port ||
        config.database !== STAGING_IDENTITY.database ||
        config.username !== STAGING_IDENTITY.username ||
        options.dialect !== 'mysql' ||
        options.dialectOptions?.socketPath ||
        options.replication
    ) {
        throw new Error('STAGING_CONNECTION_NOT_AUTHORIZED');
    }

    const rows = await sequelize.query(
        `SELECT
            DATABASE() AS database_name,
            CURRENT_USER() AS authenticated_user,
            @@port AS server_port`,
        {
            ...(transaction ? { transaction } : {}),
            type: 'SELECT',
            logging: false
        }
    );

    if (!Array.isArray(rows) || rows.length !== 1) {
        throw new Error('STAGING_DATABASE_IDENTITY_MISMATCH');
    }

    const identity = rows[0];

    if (
        !identity ||
        identity.database_name !== STAGING_IDENTITY.database ||
        identity.authenticated_user !== 'southwes_stgapp@localhost' ||
        Number(identity.server_port) !== STAGING_IDENTITY.port
    ) {
        throw new Error('STAGING_DATABASE_IDENTITY_MISMATCH');
    }

    return true;
}

module.exports = {
    verifyStagingDatabaseIdentity
};
