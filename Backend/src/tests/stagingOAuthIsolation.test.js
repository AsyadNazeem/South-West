'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
    path.resolve(__dirname, '../routes/customerAuthRoutes.js'),
    'utf8'
);

const routes = [];
let staging = true;

const handler = () => {
    throw new Error('REAL_CONTROLLER_MUST_NOT_RUN');
};

const mockExports = new Proxy(handler, {
    get() {
        return handler;
    }
});

const router = new Proxy({}, {
    get(target, method) {
        return (route, ...handlers) => {
            routes.push({ method, route, handlers });
        };
    }
});

vm.runInNewContext(source, {
    require(name) {
        if (name === 'express') {
            return { Router: () => router };
        }

        if (name === '../config/stagingEnvironment') {
            return {
                requiresStagingProtection: () => staging
            };
        }

        return mockExports;
    },
    module: { exports: {} }
});

for (const endpoint of [
    '/google',
    '/google/callback',
    '/google/exchange'
]) {
    test('blocks staging OAuth endpoint ' + endpoint, () => {
        staging = true;

        const route = routes.find(item => item.route === endpoint);
        assert.ok(route);

        let status;
        let response;
        let nextCalls = 0;

        const res = {
            status(value) {
                status = value;
                return this;
            },
            json(value) {
                response = value;
                return this;
            }
        };

        route.handlers[0]({}, res, () => nextCalls++);

        assert.equal(status, 503);
        assert.match(response.message, /disabled in staging/);
        assert.equal(nextCalls, 0);
    });

    test('preserves production OAuth endpoint ' + endpoint, () => {
        staging = false;

        const route = routes.find(item => item.route === endpoint);

        let nextCalls = 0;

        route.handlers[0]({}, {}, () => nextCalls++);

        assert.equal(nextCalls, 1);
    });
}
