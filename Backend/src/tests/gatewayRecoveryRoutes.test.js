'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const {
    createGatewayApplicationRouter
} = require('../routes/gatewayApplicationRoutes');

async function fixture(t, options = {}) {
    const calls = [];

    const application = {
        async issueRecovery(input) {
            calls.push({
                operation: 'issueRecovery',
                input
            });

            if (
                input.principal.type !== 'guest' ||
                input.principal.token !== 'a'.repeat(64)
            ) {
                throw Object.assign(
                    new Error('ORDER_UNAVAILABLE'),
                    { code: 'ORDER_UNAVAILABLE' }
                );
            }

            return {
                orderId: input.orderId,
                recoveryToken: 'b'.repeat(64),
                expiresAt: '2027-01-10T00:00:00.000Z'
            };
        },

        async getStatus(input) {
            calls.push({
                operation: 'getStatus',
                input
            });

            if (
                input.principal.type === 'recovery' &&
                input.principal.token !== 'b'.repeat(64)
            ) {
                throw Object.assign(
                    new Error('ORDER_UNAVAILABLE'),
                    { code: 'ORDER_UNAVAILABLE' }
                );
            }

            return {
                orderId: input.orderId,
                orderStatus: 'pending',
                paymentStatus: 'pending',
                orderPaymentStatus: 'unpaid',
                gatewayStatus: 'awaiting_payment'
            };
        },

        async createSession(input) {
            calls.push({
                operation: 'createSession',
                input
            });

            throw Object.assign(
                new Error('PAYMENT_UNAVAILABLE'),
                { code: 'PAYMENT_UNAVAILABLE' }
            );
        },

        async ingestWebhook() {
            calls.push({
                operation: 'ingestWebhook'
            });
            return { accepted: true };
        }
    };

    const app = express();

    app.use(express.json({
        verify(req, _res, buffer, encoding) {
            if (req.path === '/gateway/webhooks/payment') {
                req.payableRawBody = buffer;
                req.payableBodyEncoding = encoding;
            }
        }
    }));

    app.use(
        '/gateway',
        createGatewayApplicationRouter({
            application,
            enabled: true,
            customerAuth(req, res, next) {
                req.customer = { id: '50' };
                next();
            },
            ...options
        })
    );

    const server = await new Promise(resolve => {
        const instance = app.listen(
            0,
            '127.0.0.1',
            () => resolve(instance)
        );
    });

    t.after(async () => {
        await new Promise(resolve => {
            server.close(resolve);
            server.closeAllConnections?.();
        });
    });

    const base =
        `http://127.0.0.1:${server.address().port}/gateway`;

    return {
        calls,
        request(path, init) {
            return fetch(base + path, init);
        }
    };
}

test('guest recovery issuance uses checkout header', async t => {
    const f = await fixture(t);

    const response = await f.request(
        '/guest/orders/10/recovery',
        {
            method: 'POST',
            headers: {
                'X-Guest-Checkout-Token': 'a'.repeat(64)
            }
        }
    );

    assert.equal(response.status, 200);
    assert.equal(
        response.headers.get('cache-control'),
        'no-store'
    );

    assert.deepEqual(f.calls[0], {
        operation: 'issueRecovery',
        input: {
            orderId: '10',
            principal: {
                type: 'guest',
                token: 'a'.repeat(64)
            }
        }
    });
});

test('missing checkout authorization is rejected', async t => {
    const f = await fixture(t);

    const response = await f.request(
        '/guest/orders/10/recovery',
        { method: 'POST' }
    );

    assert.equal(response.status, 404);
});

test('recovery token cannot replace checkout authorization', async t => {
    const f = await fixture(t);

    const response = await f.request(
        '/guest/orders/10/recovery',
        {
            method: 'POST',
            headers: {
                'X-Gateway-Recovery-Token': 'b'.repeat(64)
            }
        }
    );

    assert.equal(response.status, 404);
});

test('recovery status uses dedicated principal', async t => {
    const f = await fixture(t);

    const response = await f.request(
        '/recovery/orders/10/status',
        {
            headers: {
                'X-Gateway-Recovery-Token': 'b'.repeat(64)
            }
        }
    );

    assert.equal(response.status, 200);

    assert.deepEqual(f.calls[0], {
        operation: 'getStatus',
        input: {
            orderId: '10',
            principal: {
                type: 'recovery',
                token: 'b'.repeat(64)
            }
        }
    });
});

test('recovery credential in query is ignored', async t => {
    const f = await fixture(t);

    const response = await f.request(
        '/recovery/orders/10/status?token=' +
        'b'.repeat(64)
    );

    assert.equal(response.status, 404);
});

test('invalid recovery token is rejected', async t => {
    const f = await fixture(t);

    const response = await f.request(
        '/recovery/orders/10/status',
        {
            headers: {
                'X-Gateway-Recovery-Token': 'invalid'
            }
        }
    );

    assert.equal(response.status, 404);
});

test('recovery namespace has no financial write routes', async t => {
    const f = await fixture(t);

    for (const path of [
        '/recovery/orders/10/session',
        '/recovery/orders/10/refund',
        '/recovery/orders/10/status',
        '/recovery/orders/10/cancel'
    ]) {
        const response = await f.request(path, {
            method: 'POST',
            headers: {
                'X-Gateway-Recovery-Token': 'b'.repeat(64)
            }
        });

        assert.equal(response.status, 404);
    }

    assert.equal(f.calls.length, 0);
});

test('recovery status is rate limited', async t => {
    const f = await fixture(t, {
        requestLimit: 2
    });

    for (let i = 0; i < 2; i++) {
        const response = await f.request(
            '/recovery/orders/10/status',
            {
                headers: {
                    'X-Gateway-Recovery-Token':
                        'b'.repeat(64)
                }
            }
        );

        assert.equal(response.status, 200);
    }

    const response = await f.request(
        '/recovery/orders/10/status'
    );

    assert.equal(response.status, 429);
    assert.equal(f.calls.length, 2);

    assert.deepEqual(await response.json(), {
        code: 'GATEWAY_RATE_LIMITED'
    });
});

test('credential issuance has stricter rate limit', async t => {
    const f = await fixture(t, {
        recoveryIssueLimit: 1
    });

    const options = {
        method: 'POST',
        headers: {
            'X-Guest-Checkout-Token': 'a'.repeat(64)
        }
    };

    const first = await f.request(
        '/guest/orders/10/recovery',
        options
    );

    const second = await f.request(
        '/guest/orders/10/recovery',
        options
    );

    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
    assert.equal(f.calls.length, 1);
});

test('disabled router blocks recovery operations', async t => {
    const f = await fixture(t, {
        enabled: false
    });

    const status = await f.request(
        '/recovery/orders/10/status'
    );

    const issue = await f.request(
        '/guest/orders/10/recovery',
        { method: 'POST' }
    );

    assert.equal(status.status, 503);
    assert.equal(issue.status, 503);
    assert.equal(f.calls.length, 0);
});

test('webhook does not share customer rate limit', async t => {
    const f = await fixture(t, {
        requestLimit: 1
    });

    await f.request('/customer/orders/10/status');

    const blocked = await f.request(
        '/customer/orders/10/status'
    );

    assert.equal(blocked.status, 429);

    const webhook = await f.request(
        '/webhooks/payment',
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: '{}'
        }
    );

    assert.equal(webhook.status, 200);
    assert.equal(f.calls.at(-1).operation, 'ingestWebhook');
});
