'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    verifyStagingDatabaseIdentity
} = require('../config/stagingDatabaseIdentity');

const env = Object.freeze({
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    PAYABLE_LIVE_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true'
});

function connection({
    options = {},
    identity = {},
    rows,
    queryError
} = {}) {
    let queryCount = 0;

    return {
        options: {
            host: 'localhost',
            port: 3306,
            dialect: 'mysql',
            ...options
        },

        config: {
            host: 'localhost',
            port: 3306,
            database: 'southwes_staging',
            username: 'southwes_stgapp',
            ...options
        },

        get queryCount() {
            return queryCount;
        },

        async query(sql, config) {
            queryCount++;

            assert.match(sql, /^\s*SELECT/i);
            assert.match(sql, /DATABASE\(\)/);
            assert.match(sql, /CURRENT_USER\(\)/);
            assert.equal(config.type, 'SELECT');
            assert.equal(config.logging, false);

            if (queryError) throw queryError;

            return rows !== undefined ? rows : [{
                database_name: 'southwes_staging',
                authenticated_user: 'southwes_stgapp@localhost',
                server_port: 3306,
                ...identity
            }];
        }
    };
}

test('accepts authorized staging database identity', async () => {
    const db = connection();

    assert.equal(
        await verifyStagingDatabaseIdentity(db, env),
        true
    );

    assert.equal(db.queryCount, 1);
});

const invalidOptions = [
    ['production database', {
        database: 'southwes_prod'
    }],
    ['production username', {
        username: 'southwes_app'
    }],
    ['external host', {
        host: 'db.example.invalid'
    }],
    ['incorrect port', {
        port: 3307
    }],
    ['incorrect dialect', {
        dialect: 'postgres'
    }],
    ['custom socket', {
        dialectOptions: {
            socketPath: '/tmp/mysql.sock'
        }
    }],
    ['replication', {
        replication: {}
    }]
];

for (const [name, options] of invalidOptions) {
    test(`rejects ${name} before querying`, async () => {
        const db = connection({ options });

        await assert.rejects(
            verifyStagingDatabaseIdentity(db, env),
            /STAGING_CONNECTION_NOT_AUTHORIZED/
        );

        assert.equal(db.queryCount, 0);
    });
}

const invalidIdentities = [
    ['actual production database', {
        database_name: 'southwes_prod'
    }],
    ['actual production account', {
        authenticated_user: 'southwes_app@localhost'
    }],
    ['unexpected account host', {
        authenticated_user: 'southwes_stgapp@%'
    }],
    ['actual incorrect port', {
        server_port: 3307
    }]
];

for (const [name, identity] of invalidIdentities) {
    test(`rejects ${name}`, async () => {
        await assert.rejects(
            verifyStagingDatabaseIdentity(
                connection({ identity }),
                env
            ),
            /STAGING_DATABASE_IDENTITY_MISMATCH/
        );
    });
}

test('rejects empty identity response', async () => {
    await assert.rejects(
        verifyStagingDatabaseIdentity(
            connection({ rows: [] }),
            env
        ),
        /STAGING_DATABASE_IDENTITY_MISMATCH/
    );
});

test('rejects multiple identity rows', async () => {
    await assert.rejects(
        verifyStagingDatabaseIdentity(
            connection({ rows: [{}, {}] }),
            env
        ),
        /STAGING_DATABASE_IDENTITY_MISMATCH/
    );
});

test('rejects invalid environment before querying', async () => {
    const db = connection();

    await assert.rejects(
        verifyStagingDatabaseIdentity(db, {
            ...env,
            DB_NAME: 'southwes_prod'
        }),
        /STAGING_DATABASE_NOT_AUTHORIZED/
    );

    assert.equal(db.queryCount, 0);
});

test('rejects database query failure', async () => {
    await assert.rejects(
        verifyStagingDatabaseIdentity(
            connection({
                queryError: new Error('Connection failed')
            }),
            env
        ),
        /Connection failed/
    );
});


test('supports the installed Sequelize connection structure', async () => {
    const { Sequelize } = require('sequelize');

    const db = new Sequelize(
        'southwes_staging',
        'southwes_stgapp',
        'placeholder-not-a-real-password',
        {
            host: 'localhost',
            port: '3306',
            dialect: 'mysql',
            logging: false
        }
    );

    let queryCount = 0;

    db.query = async () => {
        queryCount++;

        return [{
            database_name: 'southwes_staging',
            authenticated_user: 'southwes_stgapp@localhost',
            server_port: 3306
        }];
    };

    try {
        assert.equal(
            await verifyStagingDatabaseIdentity(db, env),
            true
        );

        assert.equal(queryCount, 1);
    } finally {
        await db.close();
    }
});

test('rejects missing Sequelize connection configuration', async () => {
    const db = connection();
    delete db.config;

    await assert.rejects(
        verifyStagingDatabaseIdentity(db, env),
        /STAGING_CONNECTION_NOT_AUTHORIZED/
    );

    assert.equal(db.queryCount, 0);
});

test('rejects mismatched actual connection host', async () => {
    const db = connection();
    db.config.host = 'db.example.invalid';

    await assert.rejects(
        verifyStagingDatabaseIdentity(db, env),
        /STAGING_CONNECTION_NOT_AUTHORIZED/
    );

    assert.equal(db.queryCount, 0);
});
