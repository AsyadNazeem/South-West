'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('node:http');

const {
    createGatewayApplicationRouter
} = require('../routes/gatewayApplicationRoutes');

async function fixture(t, enabled = true) {
    const calls = [];

    const application = {
        async createSession(input) {
            calls.push({ operation: 'session', input });

            return {
                attemptId: '1',
                status: 'awaiting_payment',
                paymentPage: 'https://example.test/payment'
            };
        },

        async getStatus(input) {
            calls.push({ operation: 'status', input });

            return {
                orderId: input.orderId,
                paymentStatus: 'pending'
            };
        },

        async ingestWebhook(input) {
            calls.push({ operation: 'webhook', input });

            return { accepted: true };
        }
    };

    const customerAuth = (req, res, next) => {
        if (req.get('Authorization') !== 'Bearer test-token') {
            return res.status(401).json({
                code: 'UNAUTHORIZED'
            });
        }

        req.customer = { id: '20' };
        next();
    };

    const app = express();

    app.use(express.json({
        limit: '100kb',
        verify(req, res, buffer, encoding) {
            req.payableRawBody = Buffer.from(buffer);
            req.payableBodyEncoding = encoding;
        }
    }));

    app.use('/gateway', createGatewayApplicationRouter({
        application,
        customerAuth,
        enabled
    }));

    const server = http.createServer(app);

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });

    t.after(() => new Promise(resolve => {
        server.close(resolve);
    }));

    const base = `http://127.0.0.1:${server.address().port}/gateway`;

    async function request(path, options = {}) {
        const response = await fetch(base + path, options);

        return {
            status: response.status,
            cache: response.headers.get('cache-control'),
            body: await response.json()
        };
    }

    return { request, calls, application };
}

const auth = {
    Authorization: 'Bearer test-token'
};

const customerSession = '/customer/orders/10/session';
const customerStatus = '/customer/orders/10/status';
const guestSession = '/guest/orders/10/session';
const guestStatus = '/guest/orders/10/status';
const webhook = '/webhooks/payment';

test('disabled router blocks all gateway operations', async t => {
    const f = await fixture(t, false);

    for (const [path, method] of [
        [customerSession, 'POST'],
        [customerStatus, 'GET'],
        [guestSession, 'POST'],
        [guestStatus, 'GET'],
        [webhook, 'POST']
    ]) {
        const response = await f.request(path, { method });

        assert.equal(response.status, 503);
        assert.equal(response.body.code, 'GATEWAY_UNAVAILABLE');
    }

    assert.equal(f.calls.length, 0);
});

test('customer session requires authentication', async t => {
    const f = await fixture(t);

    const response = await f.request(customerSession, {
        method: 'POST'
    });

    assert.equal(response.status, 401);
    assert.equal(f.calls.length, 0);
});

test('customer status requires authentication', async t => {
    const f = await fixture(t);

    const response = await f.request(customerStatus);

    assert.equal(response.status, 401);
    assert.equal(f.calls.length, 0);
});

test('customer identity cannot be overridden by request body', async t => {
    const f = await fixture(t);

    const response = await f.request(customerSession, {
        method: 'POST',
        headers: {
            ...auth,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            customerId: '999',
            orderId: '999',
            amount: '0.01',
            paymentId: '999',
            paymentStatus: 'paid'
        })
    });

    assert.equal(response.status, 200);

    assert.deepEqual(f.calls[0].input, {
        orderId: '10',
        principal: {
            type: 'customer',
            customerId: '20'
        }
    });
});

test('customer status responses are not cacheable', async t => {
    const f = await fixture(t);

    const response = await f.request(customerStatus, {
        headers: auth
    });

    assert.equal(response.status, 200);
    assert.equal(response.cache, 'no-store');
});

test('guest token comes from header only', async t => {
    const f = await fixture(t);

    await f.request(guestSession, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Guest-Checkout-Token': 'a'.repeat(64)
        },
        body: JSON.stringify({
            token: 'b'.repeat(64),
            customerId: '999'
        })
    });

    assert.deepEqual(f.calls[0].input, {
        orderId: '10',
        principal: {
            type: 'guest',
            token: 'a'.repeat(64)
        }
    });
});

test('guest query token is not trusted', async t => {
    const f = await fixture(t);

    await f.request(
        guestStatus + '?token=' + 'a'.repeat(64)
    );

    assert.equal(
        f.calls[0].input.principal.token,
        undefined
    );
});

test('ownership rejection returns generic not found', async t => {
    const f = await fixture(t);

    f.application.getStatus = async () => {
        throw Object.assign(new Error('Private order'), {
            code: 'ORDER_UNAVAILABLE'
        });
    };

    const response = await f.request(customerStatus, {
        headers: auth
    });

    assert.equal(response.status, 404);
    assert.deepEqual(response.body, {
        code: 'ORDER_UNAVAILABLE'
    });
});

test('unexpected internal errors are sanitized', async t => {
    const f = await fixture(t);

    f.application.createSession = async () => {
        throw new Error('Sensitive database diagnostic');
    };

    const response = await f.request(customerSession, {
        method: 'POST',
        headers: auth
    });

    assert.equal(response.status, 503);

    assert.deepEqual(response.body, {
        code: 'GATEWAY_REQUEST_UNAVAILABLE'
    });
});

test('unknown outcome returns reconciliation conflict', async t => {
    const f = await fixture(t);

    f.application.createSession = async () => {
        throw Object.assign(new Error('Unknown outcome'), {
            code: 'PAYMENT_REVIEW_REQUIRED'
        });
    };

    const response = await f.request(customerSession, {
        method: 'POST',
        headers: auth
    });

    assert.equal(response.status, 409);
    assert.equal(response.body.code, 'PAYMENT_REVIEW_REQUIRED');
});

test('webhook rejects unsupported content type', async t => {
    const f = await fixture(t);

    const response = await f.request(webhook, {
        method: 'POST',
        headers: {
            'Content-Type': 'text/plain'
        },
        body: 'invalid'
    });

    assert.equal(response.status, 415);
    assert.equal(f.calls.length, 0);
});

test('webhook acknowledges successful evidence ingestion', async t => {
    const f = await fixture(t);

    const response = await f.request(webhook, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            statusCode: '9001'
        })
    });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { Status: 200 });
    assert.equal(f.calls[0].operation, 'webhook');
});

test('failed webhook persistence is not acknowledged', async t => {
    const f = await fixture(t);

    f.application.ingestWebhook = async () => {
        throw new Error('Persistence failed');
    };

    const response = await f.request(webhook, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: '{}'
    });

    assert.equal(response.status, 503);
    assert.deepEqual(response.body, {
        code: 'WEBHOOK_NOT_ACCEPTED'
    });
});


test('webhook preserves raw numeric signed values', async t => {
    const f = await fixture(t);

    const response = await f.request(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"payableAmount":100.00,"statusCode":1}'
    });

    assert.equal(response.status, 200);
    assert.equal(f.calls[0].input.payableAmount, '100.00');
    assert.equal(f.calls[0].input.statusCode, '1');
});

test('webhook rejects duplicate keys before ingestion', async t => {
    const f = await fixture(t);

    const response = await f.request(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"statusCode":1,"statusCode":2}'
    });

    assert.equal(response.status, 503);
    assert.equal(f.calls.length, 0);
});

test('webhook does not acknowledge an unaccepted result', async t => {
    const f = await fixture(t);

    f.application.ingestWebhook = async () => ({
        accepted: false
    });

    const response = await f.request(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
    });

    assert.equal(response.status, 503);
});


// PAYABLE_RETURN_ROUTE_TESTS

test('customer verification requires authentication', async t => {
    const f = await fixture(t);

    const response = await f.request(
        '/customer/orders/10/verify',
        { method: 'POST' }
    );

    assert.equal(response.status, 401);
    assert.equal(f.calls.length, 0);
});

test('customer verification ignores browser payment fields', async t => {
    const f = await fixture(t);

    f.application.verifyPayment = async input => {
        f.calls.push(input);
        return { checked: true, settled: false };
    };

    const response = await f.request(
        '/customer/orders/10/verify',
        {
            method: 'POST',
            headers: {
                ...auth,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                customerId: '999',
                orderId: '999',
                statusCode: '1',
                uid: 'UNTRUSTED',
                amount: '0.01'
            })
        }
    );

    assert.equal(response.status, 200);
    assert.equal(response.cache, 'no-store');

    assert.deepEqual(f.calls[0], {
        orderId: '10',
        principal: {
            type: 'customer',
            customerId: '20'
        }
    });
});

test('guest verification uses authorization header only', async t => {
    const f = await fixture(t);

    f.application.verifyPayment = async input => {
        f.calls.push(input);
        return { checked: false, settled: false };
    };

    const response = await f.request(
        '/guest/orders/10/verify?token=UNTRUSTED',
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Guest-Checkout-Token': 'a'.repeat(64)
            },
            body: JSON.stringify({
                token: 'UNTRUSTED',
                paymentStatus: 'paid'
            })
        }
    );

    assert.equal(response.status, 200);

    assert.deepEqual(f.calls[0], {
        orderId: '10',
        principal: {
            type: 'guest',
            token: 'a'.repeat(64)
        }
    });
});

test('disabled gateway rejects verification', async t => {
    const f = await fixture(t, false);

    const response = await f.request(
        '/customer/orders/10/verify',
        { method: 'POST', headers: auth }
    );

    assert.equal(response.status, 503);
    assert.equal(f.calls.length, 0);
});
