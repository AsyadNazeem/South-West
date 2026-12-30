'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const workers = [
    'warranty-mail.js',
    'review-email.js',
    'warranty-video-worker.js',
    'merchant-sync.js'
];

for (const worker of workers) {
    for (const identity of [
        { APP_ENV: 'staging' },
        { TEST_DOTENV_STAGING: 'yes' },
        { DB_NAME: 'southwes_staging' },
        { DB_USER: 'southwes_stgapp' }
    ]) {
        test('blocks ' + worker + ' using ' + Object.keys(identity)[0], () => {
            const target = path.resolve(__dirname, '../../scripts', worker);

            const script = `
                const Module = require('node:module');
                const originalLoad = Module._load;

                Module._load = function(request) {
                    if (request === 'dotenv' && process.env.TEST_DOTENV_STAGING) {
                        return { config() { process.env.APP_ENV = 'staging'; } };
                    }
                    if (
                        request === ${JSON.stringify(target)} ||
                        request === '../src/config/stagingEnvironment' ||
                        request === 'node:path'
                    ) {
                        return originalLoad.apply(this, arguments);
                    }

                    throw new Error('UNEXPECTED_MODULE_BLOCKED');
                };

                require(${JSON.stringify(target)});
            `;

            const result = spawnSync(
                process.execPath,
                ['-e', script],
                {
                    env: {
                        PATH: process.env.PATH || '',
                        ...identity
                    },
                    encoding: 'utf8',
                    timeout: 5000
                }
            );

            assert.ifError(result.error);
            assert.equal(result.status, 1);
            assert.match(
                result.stderr,
                /STAGING_STANDALONE_WORKER_BLOCKED/
            );
            assert.doesNotMatch(
                result.stderr,
                /UNEXPECTED_MODULE_BLOCKED/
            );
        });
    }
}

for (const entry of ['.sequelizerc', 'scripts/warranty-preflight.js', 'scripts/payable-sandbox-webhook.cjs']) {
    test('prevents staging standalone startup of ' + entry, () => {
        const file = path.resolve(__dirname, '../..', entry);
        const result = spawnSync(process.execPath, [file], {
            cwd: require('node:os').tmpdir(), env: { APP_ENV: 'staging' }, encoding: 'utf8', timeout: 3000
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /STAGING_(STANDALONE_WORKER_BLOCKED|USE_PROTECTED_MIGRATION_RUNNER)/);
    });
}
