'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGatewayNotificationRetry, retryDecision } = require('../services/gatewayNotificationRetry');

const eligible = {
    status: 'failed', attempts: 5, manual_retry_safe_history: 1,
    last_attempt_at: new Date(), due: 1, failure_category: 'not_accepted'
};

test('manual policy distinguishes acceptance, live and expired leases, waiting, and exhausted safe failures', () => {
    assert.equal(retryDecision(eligible), 'eligible');
    for (const [overrides, reason] of [
        [{ status: 'sent' }, 'accepted'], [{ acceptance_reference: 'provider-accepted' }, 'accepted'],
        [{ status: 'processing', due: 0 }, 'active_claim'], [{ status: 'processing' }, 'interrupted_claim'],
        [{ status: 'pending', attempts: 0 }, 'awaiting_delivery'], [{ status: 'pending', attempts: 2 }, 'automatic_retry_scheduled'],
        [{ status: 'pending', manual_retry_attempt: 6 }, 'manual_retry_scheduled'],
        [{ failure_category: 'acceptance_unknown' }, 'acceptance_unknown'],
        [{ failure_category: 'recipient_rejected' }, 'recipient_rejected'],
        [{ failure_category: 'recipient_changed' }, 'recipient_changed'],
        [{ failure_category: 'recipient_invalid' }, 'recipient_invalid'],
        [{ failure_category: 'financial_state_conflict' }, 'financial_state_conflict'],
        [{ failure_category: 'reconciliation_required' }, 'reconciliation_required'],
        [{ manual_retry_attempt: 6, attempts: 6 }, 'manual_allowance_used'],
        [{ manual_retry_safe_history: 0 }, 'delivery_history_requires_review'],
        [{ attempts: 4 }, 'delivery_history_requires_review'],
        [{ failure_category: 'retry_exhausted' }, 'retry_exhausted']
    ]) assert.equal(retryDecision({ ...eligible, ...overrides }), reason);
});

test('invalid retry requests are rejected before SQL', async () => {
    const service = createGatewayNotificationRetry({ models: { sequelize: { transaction: assert.fail } } });
    for (const input of [null, {}, { confirmed: true, idempotencyKey: 'bad' },
        { confirmed: false, idempotencyKey: '00000000-0000-4000-a000-000000000000' },
        { confirmed: true, idempotencyKey: '00000000-0000-4000-a000-000000000000', email: 'fixture@example.invalid' }]) {
        await assert.rejects(service.schedule({ paymentId: '10', operatorId: '1', input }), { code: 'INVALID_NOTIFICATION_RETRY' });
    }
});
