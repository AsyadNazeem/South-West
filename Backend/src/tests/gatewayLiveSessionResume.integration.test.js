'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { liveSdkEnv, identity } = require('./fixtures/payableLiveFixture');
const { encryptIndicator } = require('../services/gatewaySessionCrypto');
const { readLiveResume } = require('../services/gatewayLiveSessionResume');

function fixture() {
    const now = Date.parse('2026-12-17T08:00:00.000Z');
    const env = liveSdkEnv({
        PAYABLE_LIVE_SESSION_RESUME_ENABLED: 'true',
        PAYABLE_LIVE_SESSION_RESUME_MAX_MINUTES: '20',
        PAYABLE_LIVE_SESSION_RESUME_FROM: '2026-12-17T07:00:00.000Z'
    });
    const order = {
        id: 12, customer_id: 4, order_type: 'online', status: 'pending',
        payment_status: 'unpaid', fulfillment_status: 'unfulfilled',
        subtotal: '1850.00', discount_amount: '0.00', tax_amount: '0.00',
        shipping_amount: '550.00', total_amount: '2400.00', invoice_number: 'FIXTURE-12'
    };
    const payment = {
        id: 8, order_id: 12, payment_method: 'card', payment_status: 'pending', amount: '2400.00'
    };
    const attempt = {
        id: 1, payment_id: 8, order_id: 12, provider: 'payable', environment: 'live',
        provenance: 'live_provider', status: 'awaiting_payment', expected_amount: '2400.00',
        currency: 'LKR', created_at: new Date(now - 60000), provider_session_uid: 'original-uid',
        provider_status_indicator: encryptIndicator('private-indicator', 'payable:live:1:original-uid', env)
    };
    const invoice = { ...order, status: 'draft', paid_amount: '0.00', balance_amount: '2400.00' };
    const stock = { id: 96, item_id: 2, variant_id: 3, location_id: 1, is_active: true,
        quantity_reserved: '1.000', quantity_on_hand: '10.000' };
    const reservation = { id: 5, order_id: 12, stock_id: 96, item_id: 2, variant_id: 3, location_id: 1,
        quantity: '1.000', status: 'reserved' };
    const outcome = { gatewayStatus: 'awaiting_payment', reconciliationRequired: false };
    const reads = [];
    const sequelize = {
        async query(sql, options) {
            reads.push(sql);
            assert.ok(!/\b(?:UPDATE|INSERT|DELETE)\b/i.test(sql.replace(/FOR UPDATE/g, '')));
            assert.equal(options.transaction, transaction);
            if (sql.includes('DATABASE()')) return [[identity]];
            if (sql.includes('JOIN inventory_stock')) return [reservation];
            if (sql.includes('WHERE id = :id')) return [reservation];
            if (sql.includes('WHERE stock_id = :stockId')) return [reservation];
            throw new Error('Unexpected query');
        }
    };
    const transaction = { sequelize, LOCK: { UPDATE: 'UPDATE', SHARE: 'SHARE' } };
    const models = {
        sequelize,
        GatewayPaymentAttempt: { unscoped: () => ({
            findOne: async options => {
                assert.deepEqual(options.where, { id: 1, order_id: 12, payment_id: 8 });
                assert.equal(options.lock, 'UPDATE');
                return attempt;
            }
        }) },
        Invoice: { findAll: async () => [invoice] },
        OrderItem: { findAll: async () => [{ item_id: 2, variant_id: 3, quantity: '1.000' }] },
        Item: { findByPk: async () => ({ id: 2, is_active: true }) },
        ItemVariant: { findByPk: async () => ({ id: 3, item_id: 2, is_active: true }) },
        InventoryLocation: { findByPk: async () => ({ id: 1, is_active: true, location_type: 'online' }) },
        InventoryStock: { findByPk: async () => stock },
        InventoryStockMovement: { count: async () => 0 }
    };
    return { input: { models, env, order, payment, attempts: [attempt], outcome, transaction, lock: true, now: () => now },
        invoice, reservation, stock, reads };
}

test('same-session resume rechecks invoice and complete reservation without a write', async () => {
    const f = fixture();
    const result = await readLiveResume(f.input);
    assert.deepEqual(result.continuation, { action: 'resume_existing', reason: 'EXISTING_SESSION_AVAILABLE' });
    assert.equal(result.paymentPage, 'https://ipgpayment.payable.lk/ipg/pro?uid=original-uid');
    assert.ok(f.reads.length >= 4);
    assert.equal(f.stock.quantity_reserved, '1.000');
    assert.equal(f.invoice.paid_amount, '0.00');
});

test('multiple attempts, signed success and invalid stock or invoice never return a payment URL', async () => {
    for (const change of [
        f => f.input.attempts.push({ ...f.input.attempts[0], id: 99 }),
        f => { f.input.outcome.gatewayStatus = 'pending_verification'; },
        f => { f.input.outcome.reconciliationRequired = true; },
        f => { f.invoice.balance_amount = '0.00'; },
        f => { f.reservation.status = 'released'; },
        f => { f.stock.quantity_reserved = '0.000'; }
    ]) {
        const f = fixture();
        change(f);
        assert.equal(await readLiveResume(f.input), null);
    }
});
