'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    requiresStagingProtection,
    assertStagingConfiguration
} = require('../config/stagingEnvironment');

const stagingRoot =
    '/home/southwes/southwest-staging-backend';

const productionRoot =
    '/home/southwes/southwest-backend';

const localRoot =
    '/Users/developer/South-West/Backend';

const productionEnv = Object.freeze({
    APP_ENV: 'production',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_prod',
    DB_USER: 'southwes_app'
});

const scenarios = [
    [
        'detects explicit staging application identity',
        { APP_ENV: 'staging' },
        localRoot,
        true
    ],
    [
        'detects staging database name alone',
        { DB_NAME: 'southwes_staging' },
        localRoot,
        true
    ],
    [
        'detects staging database username alone',
        { DB_USER: 'southwes_stgapp' },
        localRoot,
        true
    ],
    [
        'detects staging deployment directory alone',
        {},
        stagingRoot,
        true
    ],
    [
        'detects staging with production environment settings',
        productionEnv,
        stagingRoot,
        true
    ],
    [
        'detects staging with trailing directory separator',
        {},
        stagingRoot + '/',
        true
    ],
    [
        'detects normalized staging deployment directory',
        {},
        stagingRoot + '/src/..',
        true
    ],
    [
        'detects staging despite incorrect application identity',
        {
            APP_ENV: 'production',
            DB_NAME: 'southwes_staging'
        },
        localRoot,
        true
    ],
    [
        'detects staging despite incorrect database identity',
        {
            APP_ENV: 'staging',
            DB_NAME: 'southwes_prod'
        },
        localRoot,
        true
    ],
    [
        'preserves normal production detection',
        productionEnv,
        productionRoot,
        false
    ],
    [
        'preserves normal local development detection',
        {
            NODE_ENV: 'development',
            DB_NAME: 'south_west'
        },
        localRoot,
        false
    ],
    [
        'does not classify empty local environment as staging',
        {},
        localRoot,
        false
    ],
    [
        'does not match similarly named backup directory',
        {},
        stagingRoot + '-backup',
        false
    ],
    [
        'does not match staging directory name in another location',
        {},
        '/tmp/southwest-staging-backend',
        false
    ]
];

for (const [name, env, directory, expected] of scenarios) {
    test(name, () => {
        assert.equal(
            requiresStagingProtection(env, directory),
            expected
        );
    });
}

test('detected staging rejects copied production configuration', () => {
    assert.equal(
        requiresStagingProtection(
            productionEnv,
            stagingRoot
        ),
        true
    );

    assert.throws(
        () => assertStagingConfiguration(productionEnv),
        /STAGING_ENVIRONMENT_REQUIRED/
    );
});
