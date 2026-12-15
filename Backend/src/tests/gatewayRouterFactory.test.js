'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    createGatewayRouters
} = require('../services/gatewayRouterFactory');

test('gateway routers are disabled by default', () => {
    const result = createGatewayRouters();

    assert.equal(result.customerEnabled, false);
    assert.equal(result.adminEnabled, false);
    assert.equal(typeof result.customer, 'function');
    assert.equal(typeof result.admin, 'function');
});

test('production cannot activate customer gateway', () => {
    const result = createGatewayRouters({
        env: {
            NODE_ENV: 'production',
            PAYABLE_ENABLED: 'true',
            PAYABLE_APPLICATION_ENABLED: 'true',
            PAYABLE_ENVIRONMENT: 'sandbox'
        },
        testTransport() {
            throw new Error('Unexpected transport');
        }
    });

    assert.equal(result.customerEnabled, false);
});

test('test mode requires explicit transport', () => {
    const result = createGatewayRouters({
        env: {
            NODE_ENV: 'test',
            PAYABLE_ENABLED: 'true',
            PAYABLE_APPLICATION_ENABLED: 'true',
            PAYABLE_ENVIRONMENT: 'sandbox'
        }
    });

    assert.equal(result.customerEnabled, false);
});

test('live gateway cannot activate through test factory', () => {
    const result = createGatewayRouters({
        env: {
            NODE_ENV: 'test',
            PAYABLE_ENABLED: 'true',
            PAYABLE_APPLICATION_ENABLED: 'true',
            PAYABLE_ENVIRONMENT: 'live'
        },
        testTransport() {
            throw new Error('Unexpected transport');
        }
    });

    assert.equal(result.customerEnabled, false);
});

test('admin activation requires dependencies', () => {
    assert.throws(() => createGatewayRouters({
        env: {
            PAYABLE_ADMIN_ENABLED: 'true'
        }
    }));
});

test('application without injected transport cannot dispatch payments', () => {
    const result = createGatewayRouters({
        env: {
            NODE_ENV: 'test',
            PAYABLE_ENABLED: 'true',
            PAYABLE_APPLICATION_ENABLED: 'true',
            PAYABLE_ENVIRONMENT: 'sandbox'
        },
        models: {},
        customerAuth(req, res, next) {
            next();
        }
    });

    assert.equal(result.customerEnabled, false);
});

test('admin router uses existing payment permission', () => {
    const permissions = [];

    const result = createGatewayRouters({
        env: {
            PAYABLE_ADMIN_ENABLED: 'true'
        },
        models: {},
        authenticate(req, res, next) {
            next();
        },
        requirePermission(permission) {
            permissions.push(permission);
            return (req, res, next) => next();
        }
    });

    assert.equal(result.adminEnabled, true);
    assert.equal(result.customerEnabled, false);
    assert.deepEqual(permissions, [
        'payments.view',
        'payments.update',
        'payments.create',
        'payments.update',
        'payments.create',
        'payments.update',
        'payments.update'
    ]);
});

test('admin activation is independent of provider credentials', () => {
    const result = createGatewayRouters({
        env: {
            NODE_ENV: 'production',
            PAYABLE_ENABLED: 'false',
            PAYABLE_ADMIN_ENABLED: 'true'
        },
        models: {},
        authenticate(req, res, next) {
            next();
        },
        requirePermission() {
            return (req, res, next) => next();
        }
    });

    assert.equal(result.adminEnabled, true);
    assert.equal(result.customerEnabled, false);
});
