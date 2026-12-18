'use strict';

const admitted = new WeakSet();
const cardAdmitted = new WeakSet();
const socketPath = value => value?.replace(/^\/private/, '');

async function verifyDisposableDatabase(sequelize, transaction) {
    const expectedDb = sequelize.config.database;
    const expectedSocket = socketPath(sequelize.options.dialectOptions?.socketPath);
    const fixtureSocket = socketPath(process.env.COMBO_TEST_SOCKET);
    const denied = new Error('Combo checkout requires the verified disposable MySQL fixture.');
    if (process.env.NODE_ENV !== 'test' || !/^sw_combo_test_[0-9a-f]{16}$/.test(expectedDb) ||
        !/^\/tmp\/sw-combo-db\.[A-Za-z0-9]+\/mysql\.sock$/.test(expectedSocket) ||
        expectedSocket !== fixtureSocket) throw denied;
    const [[identity]] = await sequelize.query(
        'SELECT DATABASE() AS db, @@skip_networking AS localOnly, @@socket AS socket', { transaction }
    );
    if (identity.db !== expectedDb || Number(identity.localOnly) !== 1 || socketPath(identity.socket) !== expectedSocket) throw denied;
}

async function disposableComboCheckout(sequelize, { card = false } = {}) {
    await verifyDisposableDatabase(sequelize);
    return (req, res, next) => {
        admitted.add(req);
        if (card) cardAdmitted.add(req);
        res.set('Cache-Control', 'no-store');
        next();
    };
}

async function verifyCompleteComboSchema(sequelize, transaction) {
    const denied = new Error(
        'Independent combo inventory schema is incomplete.'
    );

    const [[schema]] = await sequelize.query(
        `SELECT COUNT(*) AS count
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME IN (
             'combo_inventory',
             'combo_inventory_movements',
             'combo_inventory_reservations',
             'combo_direct_checkout_sessions'
         )`,
        { transaction }
    );

    if (Number(schema.count) !== 4) throw denied;
}

function localComboRequested() {
    return process.env.NODE_ENV === 'development' &&
        process.env.COMBO_LOCAL_TEST === '1';
}

async function verifyLocalComboDatabase(sequelize, transaction) {
    const denied = new Error(
        'Local combo checkout requires the local independent inventory database.'
    );

    if (!localComboRequested() ||
        sequelize.config.database !== 'south_west' ||
        !['127.0.0.1', 'localhost', '::1'].includes(sequelize.config.host)) {
        throw denied;
    }

    const [[identity]] = await sequelize.query(
        'SELECT DATABASE() AS db',
        { transaction }
    );

    if (identity.db !== 'south_west') throw denied;

    const inventory = require('./comboInventory');

    if (!await inventory.enabled(sequelize, transaction)) {
        throw denied;
    }

    await verifyCompleteComboSchema(sequelize, transaction);
}

async function localComboCheckout(sequelize) {
    await verifyLocalComboDatabase(sequelize);

    return (req, res, next) => {
        admitted.add(req);
        res.set('Cache-Control', 'no-store');
        next();
    };
}


function deployedComboRequested() {
    return process.env.NODE_ENV === 'production' &&
        process.env.COMBO_OFFERS_ENABLED === '1';
}

async function verifyDeployedComboDatabase(sequelize, transaction) {
    const denied = new Error(
        'Combo deployment database is not authorized or ready.'
    );

    if (!deployedComboRequested()) throw denied;

    const expected = process.env.COMBO_EXPECTED_DATABASE;

    if (!expected ||
        sequelize.config.database !== expected) {
        throw denied;
    }

    const staging = require('../config/stagingEnvironment');

    if (staging.requiresStagingProtection()) {
        staging.assertStagingConfiguration();
        if (expected !== staging.STAGING_IDENTITY.database) {
            throw denied;
        }

        const [[actual]] = await sequelize.query(
            `SELECT DATABASE() AS db,
                    CURRENT_USER() AS authenticated_user,
                    @@port AS server_port,
                    @@skip_networking AS isolated`,
            { transaction, logging: false }
        );

        if (
            !actual ||
            actual.db !== staging.STAGING_IDENTITY.database ||
            actual.authenticated_user !==
                staging.STAGING_IDENTITY.username + '@localhost' ||
            Number(actual.server_port) !==
                staging.STAGING_IDENTITY.port ||
            ![0, '0'].includes(actual.isolated)
        ) {
            throw denied;
        }
    } else {
        if (expected !== 'southwes_prod') throw denied;

        const {
            verifyPayableLiveDatabaseIdentity
        } = require('../config/payableLiveDatabaseIdentity');

        await verifyPayableLiveDatabaseIdentity(
            sequelize,
            process.env,
            transaction
        );
    }

    const [[identity]] = await sequelize.query(
        'SELECT DATABASE() AS db',
        { transaction }
    );

    if (identity.db !== expected) throw denied;

    const inventory = require('./comboInventory');

    if (!await inventory.enabled(sequelize, transaction)) {
        throw denied;
    }

    await verifyCompleteComboSchema(sequelize, transaction);
}

async function applicationComboEnabled(sequelize, transaction) {
    try {
        if (localComboRequested()) {
            await verifyLocalComboDatabase(sequelize, transaction);
            return true;
        }

        if (deployedComboRequested()) {
            await verifyDeployedComboDatabase(sequelize, transaction);
            return true;
        }

        return false;
    } catch {
        return false;
    }
}


async function applicationComboAdmission(req, res, next) {
    if (!localComboRequested() && !deployedComboRequested()) {
        return next();
    }

    try {
        const { sequelize } = require('../models');

        if (!await applicationComboEnabled(sequelize)) {
            return next();
        }

        admitted.add(req);

        if (
            deployedComboRequested() &&
            process.env.COMBO_CARD_ENABLED === '1'
        ) {
            cardAdmitted.add(req);
        }

        res.set('Cache-Control', 'no-store');
    } catch {
        admitted.delete(req);
        cardAdmitted.delete(req);
    }

    return next();
}

const comboCheckoutAdmitted = req => admitted.has(req);
const comboCardCheckoutAdmitted = req => cardAdmitted.has(req);
module.exports = {
    disposableComboCheckout,
    localComboCheckout,
    localComboRequested,
    verifyLocalComboDatabase,
    comboCheckoutAdmitted,
    comboCardCheckoutAdmitted,
    verifyDisposableDatabase,
    deployedComboRequested,
    verifyDeployedComboDatabase,
    applicationComboEnabled,
    applicationComboAdmission
};
