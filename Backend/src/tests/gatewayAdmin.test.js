'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const {
    calculateRefundBalance,
    summarizePayment,
    createGatewayAdmin
} = require('../services/gatewayAdminService');

const {
    createGatewayAdminRouter
} = require('../routes/gatewayAdminRoutes');

function refund(status, amount = '20.00') {
    return {
        attempt_id: '30',
        provider: 'payable',
        environment: 'sandbox',
        status,
        amount,
        provider_refund_transaction_id:
            status === 'completed' ? 'refund-tx' : null
    };
}

function fixture() {
    return {
        order: {
            id: '10',
            order_type: 'online',
            payment_status: 'paid',
            total_amount: '100.00'
        },
        payment: {
            id: '20',
            order_id: '10',
            payment_method: 'card',
            payment_status: 'paid',
            amount: '100.00',
            transaction_reference: 'provider-tx'
        },
        attempts: [{
            id: '30',
            payment_id: '20',
            order_id: '10',
            provider: 'payable',
            environment: 'sandbox',
            currency: 'LKR',
            expected_amount: '100.00',
            status: 'confirmed',
            merchant_invoice_ref: 'invoice-1',
            provider_order_id: 'provider-order',
            provider_transaction_id: 'provider-tx'
        }],
        refunds: []
    };
}

test('exact refund balance without refunds', () => {
    assert.deepEqual(
        calculateRefundBalance('100.00', []),
        {
            originalAmount: '100.00',
            completedAmount: '0.00',
            reservedAmount: '0.00',
            availableAmount: '100.00',
            expectedPaymentStatus: 'paid'
        }
    );
});

test('completed and reserved balances are separate', () => {
    const result = calculateRefundBalance('100.00', [
        refund('completed', '20.00'),
        refund('pending', '10.00'),
        refund('unknown', '5.00')
    ]);

    assert.equal(result.completedAmount, '20.00');
    assert.equal(result.reservedAmount, '15.00');
    assert.equal(result.availableAmount, '65.00');
});

test('failed and cancelled refunds release balance', () => {
    const result = calculateRefundBalance('100.00', [
        refund('failed'),
        refund('cancelled')
    ]);

    assert.equal(result.availableAmount, '100.00');
});

test('minor unit arithmetic is exact', () => {
    const result = calculateRefundBalance('0.30', [
        refund('completed', '0.10'),
        refund('pending', '0.20')
    ]);

    assert.equal(result.availableAmount, '0.00');
});

test('full refund produces refunded status', () => {
    const result = calculateRefundBalance('100.00', [
        refund('completed', '100.00')
    ]);

    assert.equal(
        result.expectedPaymentStatus,
        'refunded'
    );
});

test('excessive refund totals fail closed', () => {
    assert.throws(
        () => calculateRefundBalance('100.00', [
            refund('completed', '90.00'),
            refund('pending', '20.00')
        ]),
        { code: 'FINANCIAL_REVIEW_REQUIRED' }
    );
});

test('invalid refund statuses fail closed', () => {
    assert.throws(
        () => calculateRefundBalance('100.00', [
            refund('unexpected')
        ]),
        { code: 'FINANCIAL_REVIEW_REQUIRED' }
    );
});

test('invalid monetary representations fail closed', () => {
    for (const amount of [
        '0.00', '-1.00', '1.001',
        'NaN', 100, null
    ]) {
        assert.throws(
            () => calculateRefundBalance(amount, []),
            { code: 'FINANCIAL_REVIEW_REQUIRED' }
        );
    }
});

test('consistent confirmed payment is summarized', () => {
    const result = summarizePayment(fixture());

    assert.equal(result.gatewayStatus, 'confirmed');
    assert.equal(result.reconciliationRequired, false);
    assert.equal(
        result.refundBalance.availableAmount,
        '100.00'
    );
    assert.equal(result.refundDispatchEnabled, false);
    assert.equal(result.refundReservationEnabled, false);
});

test('COD has no gateway refund balance', () => {
    const f = fixture();
    f.payment.payment_method = 'cash';
    f.attempts = [];

    const result = summarizePayment(f);

    assert.equal(
        result.gatewayStatus,
        'not_applicable'
    );

    assert.equal(result.refundBalance, null);
});

test('unknown attempt requires reconciliation', () => {
    const f = fixture();
    f.attempts[0].status = 'unknown';

    const result = summarizePayment(f);

    assert.equal(result.reconciliationRequired, true);
    assert.equal(result.refundBalance, null);
});

test('multiple attempts cannot produce available balance', () => {
    const f = fixture();
    f.attempts.push({ ...f.attempts[0], id: '31' });

    const result = summarizePayment(f);

    assert.equal(result.reconciliationRequired, true);
    assert.equal(result.refundBalance, null);
});

test('mismatched payment amount requires review', () => {
    const f = fixture();
    f.payment.amount = '99.00';

    assert.equal(
        summarizePayment(f).reconciliationRequired,
        true
    );
});

test('conflicting provider reference requires review', () => {
    const f = fixture();
    f.payment.transaction_reference = 'wrong';

    assert.equal(
        summarizePayment(f).refundBalance,
        null
    );
});

test('unsynchronized refund status requires review', () => {
    const f = fixture();
    f.refunds.push(refund('completed'));

    assert.equal(
        summarizePayment(f).reconciliationRequired,
        true
    );
});

test('synchronized partial refund preserves balance', () => {
    const f = fixture();

    f.payment.payment_status = 'partially_refunded';
    f.order.payment_status = 'partially_refunded';
    f.refunds.push(refund('completed'));

    const result = summarizePayment(f);

    assert.equal(
        result.refundBalance.availableAmount,
        '80.00'
    );
});

test('unknown refund remains reserved', () => {
    const f = fixture();
    f.refunds.push(refund('unknown'));

    const result = summarizePayment(f);

    assert.equal(result.reconciliationRequired, true);
    assert.equal(
        result.refundBalance.availableAmount,
        '80.00'
    );
});

test('cross-environment refund requires review', () => {
    const f = fixture();

    f.refunds.push({
        ...refund('pending'),
        environment: 'live'
    });

    assert.equal(
        summarizePayment(f).refundBalance,
        null
    );
});

test('completed refund without reference requires review', () => {
    const f = fixture();

    f.refunds.push({
        ...refund('completed'),
        provider_refund_transaction_id: null
    });

    assert.equal(
        summarizePayment(f).refundBalance,
        null
    );
});

test('missing attempt cannot imply verified payment', () => {
    const f = fixture();
    f.attempts = [];

    const result = summarizePayment(f);

    assert.equal(result.reconciliationRequired, true);
    assert.equal(result.refundBalance, null);
});

test('overview reads share a transaction', async () => {
    const f = fixture();
    const transaction = {};
    const calls = [];

    function check(options) {
        assert.equal(options.transaction, transaction);
        calls.push(true);
    }

    const service = createGatewayAdmin({
        models: {
            sequelize: {
                async transaction(options, callback) {
                    assert.equal(
                        options.isolationLevel,
                        'REPEATABLE READ'
                    );

                    return callback(transaction);
                }
            },
            Payment: {
                async findByPk(id, options) {
                    check(options);
                    return f.payment;
                }
            },
            Order: {
                async findByPk(id, options) {
                    check(options);
                    return f.order;
                }
            },
            GatewayPaymentAttempt: {
                async findAll(options) {
                    check(options);
                    return f.attempts;
                }
            },
            GatewayRefund: {
                async findAll(options) {
                    check(options);
                    return f.refunds;
                }
            }
        }
    });

    const result =
        await service.getPaymentOverview('20');

    assert.equal(result.gatewayStatus, 'confirmed');
    assert.equal(calls.length, 4);
});

test('queue queries are scoped and omit signed secrets', async () => {
    const calls = [];
    const transaction = {};

    const service = createGatewayAdmin({
        models: {
            sequelize: {
                async transaction(options, callback) {
                    return callback(transaction);
                },
                async query(sql, options) {
                    calls.push(sql);

                    assert.equal(
                        options.transaction,
                        transaction
                    );

                    assert.deepEqual(
                        options.replacements,
                        {
                            environment: 'sandbox',
                            limit: 25
                        }
                    );

                    assert.doesNotMatch(
                        sql,
                        /signed_merchant_key|signed_check_value|SELECT\s+\*/i
                    );

                    return [[], {}];
                }
            }
        }
    });

    const result =
        await service.getReconciliationQueue({
            limit: 25
        });

    assert.equal(result.readOnly, true);
    assert.equal(calls.length, 2);
});

test('invalid queue filters never query database', async () => {
    const service = createGatewayAdmin({
        models: {
            sequelize: {
                transaction() {
                    assert.fail('Unexpected database access');
                }
            }
        }
    });

    for (const filter of [
        { limit: 0 },
        { limit: 101 },
        { limit: '50' },
        { environment: 'invalid' }
    ]) {
        await assert.rejects(
            service.getReconciliationQueue(filter),
            { code: 'INVALID_FILTER' }
        );
    }
});

async function httpFixture(t, enabled = true, liveOperationsOnly = false) {
    const calls = [];

    const service = {
        async getPaymentOverview(id) {
            calls.push(['payment', id]);

            if (id === '999') {
                throw new Error('Sensitive SQL error');
            }

            return { paymentId: id };
        },
        async getReconciliationQueue(filters) {
            calls.push(['queue', filters]);
            return { readOnly: true };
        },
        async recoverPaymentEvidence(input) {
            calls.push(['recover', input]);
            return { status: 'settled' };
        },
        async releaseTerminalFailure(input) {
            calls.push(['terminal', input]);
            return { status: 'released' };
        }
    };

    const app = express();

    app.use(createGatewayAdminRouter({
        enabled,
        terminalRecoveryEnabled: true,
        liveOperationsOnly,
        service,
        authenticate(req, res, next) {
            if (!req.get('Authorization')) {
                return res.sendStatus(401);
            }

            req.user = { id: 17 };
            next();
        },
        requirePermission(permission) {
            return (req, res, next) => {
                const token = req.get('Authorization');
                const permitted = permission === 'payments.view'
                    ? ['viewer', 'admin'].includes(token)
                    : permission === 'payments.update' && token === 'admin';
                if (!permitted) {
                    return res.sendStatus(403);
                }

                next();
            };
        }
    }));

    const server = await new Promise(resolve => {
        const s = app.listen(
            0, '127.0.0.1', () => resolve(s)
        );
    });

    t.after(() => new Promise(resolve => {
        server.close(resolve);
    }));

    const base =
        `http://127.0.0.1:${server.address().port}`;

    return {
        calls,
        request(path, options = {}) {
            return fetch(base + path, options);
        }
    };
}

test('disabled admin router blocks reads', async t => {
    const f = await httpFixture(t, false);

    const response =
        await f.request('/payments/20');

    assert.equal(response.status, 503);
    assert.equal(f.calls.length, 0);
});

test('admin endpoint requires authentication', async t => {
    const f = await httpFixture(t);

    const response =
        await f.request('/payments/20');

    assert.equal(response.status, 401);
    assert.equal(f.calls.length, 0);
});

test('admin endpoint requires payments.view', async t => {
    const f = await httpFixture(t);

    const response = await f.request('/payments/20', {
        headers: { Authorization: 'other' }
    });

    assert.equal(response.status, 403);
    assert.equal(f.calls.length, 0);
});

test('authorized payment overview is non-cacheable', async t => {
    const f = await httpFixture(t);

    const response = await f.request('/payments/20', {
        headers: { Authorization: 'viewer' }
    });

    assert.equal(response.status, 200);
    assert.equal(
        response.headers.get('cache-control'),
        'no-store'
    );

    assert.deepEqual(
        await response.json(),
        { paymentId: '20' }
    );
});

test('reconciliation queue is protected', async t => {
    const f = await httpFixture(t);

    const response =
        await f.request('/reconciliation?limit=25', {
            headers: { Authorization: 'viewer' }
        });

    assert.equal(response.status, 200);

    assert.deepEqual(f.calls[0], [
        'queue',
        { environment: 'sandbox', limit: 25 }
    ]);
});

test('recovery requires payments.update and only accepts an evidence digest', async t => {
    const f = await httpFixture(t);
    const digest = 'c'.repeat(64);
    const denied = await f.request(`/payment-evidence/${digest}/recover`, {
        method: 'POST', headers: { Authorization: 'viewer', 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: '999999.99', status: 'paid' })
    });
    assert.equal(denied.status, 403);
    assert.equal(f.calls.length, 0);

    const allowed = await f.request(`/payment-evidence/${digest}/recover`, {
        method: 'POST', headers: { Authorization: 'admin', 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: '999999.99', status: 'paid' })
    });
    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), { status: 'settled' });
    assert.deepEqual(f.calls[0], ['recover', { digest, adminId: 17 }]);
});

test('invalid limit cannot invoke service', async t => {
    const f = await httpFixture(t);

    const response =
        await f.request('/reconciliation?limit=abc', {
            headers: { Authorization: 'viewer' }
        });

    assert.equal(response.status, 400);
    assert.equal(f.calls.length, 0);
});

test('financial write operations are unavailable', async t => {
    const f = await httpFixture(t);

    for (const method of [
        'POST', 'PATCH', 'PUT', 'DELETE'
    ]) {
        const response = await f.request(
            '/payments/20',
            {
                method,
                headers: { Authorization: 'viewer' }
            }
        );

        assert.equal(response.status, 404);
    }

    assert.equal(f.calls.length, 0);
});

test('internal errors do not expose database details', async t => {
    const f = await httpFixture(t);

    const response = await f.request('/payments/999', {
        headers: { Authorization: 'viewer' }
    });

    assert.equal(response.status, 503);

    assert.deepEqual(await response.json(), {
        code: 'GATEWAY_ADMIN_REQUEST_UNAVAILABLE'
    });
});

test('admin recovery fails closed unless sandbox settlement is explicitly active', async () => {
    const service = createGatewayAdmin({
        models: { sequelize: { async query() { assert.fail('Should not query'); } } },
        env: {},
        identityVerifier() { assert.fail('Should not inspect database'); }
    });
    await assert.rejects(
        service.recoverPaymentEvidence({ digest: 'a'.repeat(64), adminId: 7 }),
        { code: 'RECOVERY_UNAVAILABLE' }
    );
});

test('admin recovery reuses settlement and audits a bounded evidence retry', async () => {
    const statements = [];
    const env = {
        ...require('./fixtures/localPayableSandbox'),
        NODE_ENV: 'development', PAYABLE_ENABLED: 'true',
        PAYABLE_APPLICATION_ENABLED: 'true', PAYABLE_SDK_ENABLED: 'true',
        PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_LIVE_ENABLED: 'false',
        PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true',
        PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true',
        DB_HOST: 'localhost', DB_PORT: '3306', DB_NAME: 'south_west',
        SANDBOX_DISABLE_EMAILS: 'true'
    };
    const models = {
        sequelize: {
            async transaction(callback) { return callback({}); },
            async query(sql, options = {}) {
                statements.push(sql);
                if (sql.includes('FROM gateway_payment_evidence')) return [[{ id: 1, status: 'needs_reconciliation' }]];
                if (sql.includes('FROM gateway_reconciliation')) return [[{ conflict_count: 0 }]];
                if (sql.includes('attempt_count')) return [[{ attempt_count: 0 }]];
                if (sql.includes('INSERT INTO gateway_payment_recovery_audit')) return [[], {}];
                if (sql.includes('LAST_INSERT_ID')) return [[{ id: 41 }], {}];
                if (sql.includes('UPDATE gateway_payment_recovery_audit')) return [[], {}];
                assert.fail(`Unexpected query: ${sql}`);
            }
        }
    };
    let settles = 0;
    const service = createGatewayAdmin({
        models,
        env,
        identityVerifier: async () => true,
        settlementFactory({ models: inputModels, env: inputEnv }) {
            assert.equal(inputModels, models);
            assert.equal(inputEnv, env);
            return { async settle(digest) { settles++; assert.equal(digest, 'b'.repeat(64)); return { status: 'settled' }; } };
        }
    });
    assert.deepEqual(await service.recoverPaymentEvidence({ digest: 'b'.repeat(64), adminId: '17' }), { status: 'settled', reason: null });
    assert.equal(settles, 1);
    assert.equal(statements.some(sql => sql.includes('UPDATE gateway_payment_recovery_audit')), true);
});

test('admin recovery rejects malformed digest and conflicts without settlement', async () => {
    let settled = false;
    const service = createGatewayAdmin({
        models: { sequelize: { async query() { return [[{ id: 1, status: 'needs_reconciliation' }]]; } } },
        env: {
            ...require('./fixtures/localPayableSandbox'),
        NODE_ENV: 'development', PAYABLE_ENABLED: 'true', PAYABLE_APPLICATION_ENABLED: 'true',
            PAYABLE_SDK_ENABLED: 'true', PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_LIVE_ENABLED: 'false',
            PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true', PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true',
            DB_HOST: 'localhost', DB_PORT: '3306', DB_NAME: 'south_west', SANDBOX_DISABLE_EMAILS: 'true'
        },
        identityVerifier: async () => true,
        settlementFactory() { settled = true; return { settle: async () => ({ status: 'settled' }) }; }
    });
    await assert.rejects(service.recoverPaymentEvidence({ digest: 'invalid', adminId: 1 }), { code: 'INVALID_EVIDENCE' });
    assert.equal(settled, false);
});

test('admin recovery preserves recorded conflicts and enforces its retry limit', async () => {
    const env = {
        ...require('./fixtures/localPayableSandbox'),
        NODE_ENV: 'development', PAYABLE_ENABLED: 'true', PAYABLE_APPLICATION_ENABLED: 'true',
        PAYABLE_SDK_ENABLED: 'true', PAYABLE_ENVIRONMENT: 'sandbox', PAYABLE_LIVE_ENABLED: 'false',
        PAYABLE_SANDBOX_CHECKOUT_ENABLED: 'true', PAYABLE_SANDBOX_SETTLEMENT_ENABLED: 'true',
        DB_HOST: 'localhost', DB_PORT: '3306', DB_NAME: 'south_west', SANDBOX_DISABLE_EMAILS: 'true'
    };
    for (const mode of ['conflict', 'rate']) {
        let settlementCalled = false;
        const service = createGatewayAdmin({
            env,
            identityVerifier: async () => true,
            settlementFactory() { settlementCalled = true; return { settle: async () => ({ status: 'settled' }) }; },
            models: {
                sequelize: {
                    async transaction(callback) { return callback({}); },
                    async query(sql) {
                        if (sql.includes('FROM gateway_payment_evidence')) return [[{ id: 1, status: 'needs_reconciliation' }]];
                        if (sql.includes('FROM gateway_reconciliation')) return [[{ conflict_count: mode === 'conflict' ? 1 : 0 }]];
                        if (sql.includes('attempt_count')) return [[{ attempt_count: mode === 'rate' ? 3 : 0 }]];
                        assert.fail('No audit or settlement write expected');
                    }
                }
            }
        });
        const code = mode === 'conflict' ? 'EVIDENCE_UNAVAILABLE' : 'RECOVERY_RATE_LIMITED';
        await assert.rejects(service.recoverPaymentEvidence({ digest: 'd'.repeat(64), adminId: 7 }), { code });
        assert.equal(settlementCalled, false);
    }
});

test('queue attaches scoped reconciliation reasons', async () => {
    const paymentDigest = 'a'.repeat(64);
    const refundDigest = 'b'.repeat(64);
    const transaction = {};
    const calls = [];

    const service = createGatewayAdmin({
        models: {
            sequelize: {
                async transaction(options, callback) {
                    assert.equal(
                        options.isolationLevel,
                        'REPEATABLE READ'
                    );

                    return callback(transaction);
                },

                async query(sql, options) {
                    calls.push(sql);

                    assert.equal(
                        options.transaction,
                        transaction
                    );

                    assert.equal(
                        options.replacements.environment,
                        'sandbox'
                    );

                    if (sql.includes('FROM gateway_payment_evidence')) {
                        assert.match(sql, /provider,\s*environment/);
                        return [[{
                            id: '1',
                            provider: 'payable',
                            environment: 'sandbox',
                            event_digest: paymentDigest,
                            status: 'needs_reconciliation'
                        }], {}];
                    }

                    if (sql.includes('FROM gateway_refund_evidence')) {
                        return [[{
                            id: '2',
                            event_digest: refundDigest,
                            status: 'needs_reconciliation'
                        }], {}];
                    }

                    assert.match(
                        sql,
                        /FROM gateway_reconciliation/
                    );

                    assert.doesNotMatch(
                        sql,
                        /signed_merchant_key|signed_check_value|SELECT\s+\*/i
                    );

                    const { kind, digests } =
                        options.replacements;

                    if (kind === 'payment') {
                        assert.deepEqual(
                            digests,
                            [paymentDigest]
                        );

                        return [[
                            {
                                event_digest: paymentDigest,
                                reason_code: 'AMOUNT_MISMATCH'
                            },
                            {
                                event_digest: paymentDigest,
                                reason_code: 'LATE_PAYMENT_SUCCESS'
                            }
                        ], {}];
                    }

                    assert.equal(kind, 'refund');

                    assert.deepEqual(
                        digests,
                        [refundDigest]
                    );

                    return [[{
                        event_digest: refundDigest,
                        reason_code: 'UNVERIFIED_REFUND_OUTCOME'
                    }], {}];
                }
            }
        }
    });

    const result =
        await service.getReconciliationQueue();

    assert.equal(calls.length, 4);
    assert.equal(result.readOnly, true);

    assert.deepEqual(
        result.payments[0].reconciliationReasons,
        [
            'AMOUNT_MISMATCH',
            'LATE_PAYMENT_SUCCESS'
        ]
    );

    assert.deepEqual(
        result.refunds[0].reconciliationReasons,
        ['UNVERIFIED_REFUND_OUTCOME']
    );
});

test('evidence without journal entries remains visible', async () => {
    const digest = 'c'.repeat(64);

    const service = createGatewayAdmin({
        models: {
            sequelize: {
                async transaction(options, callback) {
                    return callback({});
                },

                async query(sql) {
                    if (sql.includes('FROM gateway_payment_evidence')) {
                        return [[{
                            id: '1',
                            event_digest: digest,
                            status: 'needs_reconciliation'
                        }], {}];
                    }

                    return [[], {}];
                }
            }
        }
    });

    const result =
        await service.getReconciliationQueue();

    assert.equal(result.payments.length, 1);

    assert.deepEqual(
        result.payments[0].reconciliationReasons,
        []
    );
});

test('journal query failure cannot appear as an empty queue', async () => {
    const service = createGatewayAdmin({
        models: {
            sequelize: {
                async transaction(options, callback) {
                    return callback({});
                },

                async query(sql) {
                    if (sql.includes('FROM gateway_payment_evidence')) {
                        return [[{
                            id: '1',
                            event_digest: 'd'.repeat(64)
                        }], {}];
                    }

                    if (sql.includes('FROM gateway_refund_evidence')) {
                        return [[], {}];
                    }

                    throw new Error('Synthetic journal failure');
                }
            }
        }
    });

    await assert.rejects(
        service.getReconciliationQueue(),
        /Synthetic journal failure/
    );
});

test('terminal release authorizes only payment operators and takes identity from auth', async t => {
    const f = await httpFixture(t);
    const digest = 'a'.repeat(64);
    const path = `/payment-evidence/${digest}/release-terminal-failure`;
    assert.equal((await f.request(path, { method: 'POST' })).status, 401);
    assert.equal((await f.request(path, {
        method: 'POST', headers: { Authorization: 'viewer' }
    })).status, 403);
    assert.equal((await f.request(path, {
        method: 'POST', headers: { Authorization: 'admin' }, body: '{"adminId":99,"outcome":"irreversible_failure"}'
    })).status, 200);
    assert.deepEqual(f.calls, [['terminal', { digest, adminId: 17 }]]);
});

test('live admin allows scoped reads but blocks financial mutations', async t => {
    const f = await httpFixture(t, true, true);
    const headers = { Authorization: 'admin' };
    assert.equal((await f.request('/payments/1', { headers })).status, 200);
    assert.equal((await f.request('/reconciliation?environment=live', { headers })).status, 200);
    assert.equal((await f.request('/reconciliation?environment=sandbox', { headers })).status, 400);
    for (const path of [
        '/payment-evidence/' + 'a'.repeat(64) + '/recover',
        '/payment-evidence/' + 'a'.repeat(64) + '/release-terminal-failure',
        '/refund-workflow/payments/1',
        '/notification-retries/1'
    ]) {
        const response = await f.request(path, { method: 'POST', headers });
        assert.equal(response.status, 403);
        assert.equal((await response.json()).code, 'GATEWAY_LIVE_FINANCIAL_ACTION_DISABLED');
    }
});
