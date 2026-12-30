'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
    path.resolve(__dirname, '../app.js'),
    'utf8'
);

const start = source.indexOf('async function startServer() {');
const end = source.lastIndexOf('\nstartServer();');

assert.ok(start >= 0);
assert.ok(end > start);

const startupSource = source.slice(start, end);

async function simulateStartup({
    staging = true,
    failConnection = null,
    failAuthentication = false
} = {}) {
    const events = [];
    let exitCode = null;

    const startupDb = {
        async authenticate() {
            events.push('authenticate');

            if (failAuthentication) {
                throw new Error('Simulated authentication failure');
            }
        }
    };

    const modelDb = {};

    const context = {
        stagingStartupRequired: staging,

        sequelize: startupDb,

        async verifyStagingDatabaseIdentity(db) {
            const name = db === startupDb
                ? 'startup-db'
                : db === modelDb
                    ? 'model-db'
                    : 'unknown-db';

            events.push(`verify:${name}`);

            if (failConnection === name) {
                throw new Error('Simulated identity mismatch');
            }
        },

        async syncWebsiteThemes() {
            events.push('theme-sync');

            return {
                created: 0,
                updated: 0,
                unchanged: 0,
                disabled: 0
            };
        },

        sandboxEmailsDisabled() {
            events.push('email-gate');
            return staging;
        },

        require(name) {
            if (name === './models') {
                return { sequelize: modelDb };
            }

            if (
                name === '../scripts/review-email' ||
                name === '../scripts/warranty-mail'
            ) {
                return {
                    startWorker() {
                        events.push(`worker:${name}`);
                    }
                };
            }

            throw new Error('Unexpected module: ' + name);
        },

        app: {
            listen(port, callback) {
                events.push('http-listen');
                callback();
                return {};
            }
        },

        PORT: 5001,

        console: {
            log() {},
            error() {}
        },

        process: {
            env: {},
            once() {},
            exit(code) {
                exitCode = code;
                events.push(`exit:${code}`);
            }
        }
    };

    await vm.runInNewContext(
        startupSource + '\nstartServer();',
        context,
        { timeout: 1000 }
    );

    return { events, exitCode };
}

test('verifies both databases before startup writes', async () => {
    const result = await simulateStartup();

    assert.deepEqual(result.events, [
        'verify:startup-db',
        'verify:model-db',
        'authenticate',
        'theme-sync',
        'email-gate',
        'http-listen'
    ]);

    assert.equal(result.exitCode, null);
});

test('rejects incorrect startup database identity', async () => {
    const result = await simulateStartup({
        failConnection: 'startup-db'
    });

    assert.deepEqual(result.events, [
        'verify:startup-db',
        'exit:1'
    ]);

    assert.equal(result.exitCode, 1);
});

test('rejects incorrect model database identity', async () => {
    const result = await simulateStartup({
        failConnection: 'model-db'
    });

    assert.deepEqual(result.events, [
        'verify:startup-db',
        'verify:model-db',
        'exit:1'
    ]);

    assert.equal(result.exitCode, 1);
});

test('rejects authentication failure before writes', async () => {
    const result = await simulateStartup({
        failAuthentication: true
    });

    assert.deepEqual(result.events, [
        'verify:startup-db',
        'verify:model-db',
        'authenticate',
        'exit:1'
    ]);

    assert.equal(result.exitCode, 1);
});

test('staging startup does not start email workers', async () => {
    const result = await simulateStartup();

    assert.equal(
        result.events.some(event => event.startsWith('worker:')),
        false
    );

    assert.ok(result.events.includes('http-listen'));
});

test('preserves non-staging startup sequence', async () => {
    const result = await simulateStartup({
        staging: false
    });

    assert.deepEqual(result.events, [
        'authenticate',
        'theme-sync',
        'email-gate',
        'worker:../scripts/warranty-mail',
        'worker:../scripts/review-email',
        'http-listen'
    ]);

    assert.equal(result.exitCode, null);
});
