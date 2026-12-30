'use strict';

const { QueryTypes } = require('sequelize');

async function assertDisposableDatabase(sequelize, transaction) {
    const socket = sequelize.options?.dialectOptions?.socketPath;

    if (!/^\/tmp\/sw-pg6-db\.[A-Za-z0-9]+\/mysql\.sock$/.test(
        socket || ''
    )) {
        throw new Error('Disposable database required');
    }

    const [server] = await sequelize.query(`
        SELECT
            @@datadir AS dir,
            @@skip_networking AS isolated,
            DATABASE() AS database_name
    `, {
        type: QueryTypes.SELECT,
        transaction,
        logging: false
    });

    const directory = String(server.dir)
        .replace(/^\/private/, '')
        .replace(/\/$/, '');

    if (
        Number(server.isolated) !== 1 ||
        directory !== socket.replace(/mysql\.sock$/, 'data') ||
        !/^pg6_test_[a-f0-9]+$/.test(server.database_name)
    ) {
        throw new Error('Disposable database required');
    }
}

function isolatedLiveAllowed(env, requested) {
    return requested === true &&
        env.NODE_ENV === 'test' &&
        process.env.NODE_ENV === 'test' &&
        process.env.GATEWAY_DISPOSABLE_TEST_RUNNER === 'true' &&
        !require('../config/stagingEnvironment')
            .requiresStagingProtection(env);
}

module.exports = {
    assertDisposableDatabase,
    isolatedLiveAllowed
};
