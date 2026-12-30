'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createGatewayRefundWorkflow } = require('../services/gatewayRefundWorkflow');

const dependencies = { models: { sequelize: { transaction: assert.fail, query: assert.fail } } };

test('refund request rejects ambiguous amounts, reasons, idempotency keys and confirmation before SQL', async () => {
    const service = createGatewayRefundWorkflow(dependencies);
    const body = { amount: '12.00', reason: 'customer_return', idempotencyKey: randomUUID(), confirmed: true };
    for (const change of [
        { amount: '0.00' }, { amount: '-1.00' }, { amount: 12 }, { amount: '1e2' },
        { amount: '1.001' }, { amount: '10000000000000.00' }, { reason: 'operator text' },
        { idempotencyKey: 'retry' }, { confirmed: false }, { paymentId: '22' }
    ]) {
        await assert.rejects(service.request({ paymentId: '1', operatorId: '2', input: { ...body, ...change } }),
            { code: 'INVALID_REFUND_REQUEST' });
    }
    await assert.rejects(service.request({ paymentId: '1', operatorId: Number.MAX_SAFE_INTEGER + 1, input: body }),
        { code: 'INVALID_IDENTIFIER' });
});

test('decision validation prevents an execution action or missing confirmation from reaching SQL', async () => {
    const service = createGatewayRefundWorkflow(dependencies);
    for (const [action, confirmed] of [['execute', true], ['complete', true], ['approve', false], ['withdraw', 'true']]) {
        await assert.rejects(service.decide({ refundId: '1', operatorId: '2', action, confirmed }),
            { code: 'INVALID_REFUND_REQUEST' });
    }
});

test('genuine modes reject execution before invoking an injected transport or inspecting the database', async () => {
    for (const env of [
        { NODE_ENV: 'production', APP_ENV: 'production', PAYABLE_ENVIRONMENT: 'live' },
        { NODE_ENV: 'development', PAYABLE_ENVIRONMENT: 'sandbox' },
        { NODE_ENV: 'test', APP_ENV: 'staging', PAYABLE_ENVIRONMENT: 'sandbox' }
    ]) {
        const service = createGatewayRefundWorkflow({ ...dependencies, env, syntheticTransport: assert.fail });
        await assert.rejects(service.executeSynthetic({ refundId: '1', operatorId: '2' }),
            { code: 'REFUND_EXECUTION_DISABLED' });
    }
});
