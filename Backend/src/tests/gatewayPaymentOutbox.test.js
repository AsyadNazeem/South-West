'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { deliverNext, deliverNextPaidInvoice, runPaidInvoiceWorker,
    DeliveryFailure, MAX_ATTEMPTS } = require('../services/gatewayPaymentOutbox');

function fixture({ attempts = 0, status = 'pending', available = true, affected = 1 } = {}) {
    const calls = [];
    let committed = false;
    const transaction = {};
    const sequelize = {
        async transaction(fn) {
            const result = await fn(transaction);
            committed = true;
            return result;
        },
        async query(sql, options) {
            calls.push({ sql, replacements: options.replacements });
            if (sql.includes('SELECT payment_id')) {
                assert.equal(options.transaction, transaction);
                return available ? [{ payment_id: '10', invoice_id: '20', attempts, status }] : [];
            }
            if (options.transaction) return [];
            assert.equal(committed, true);
            return [undefined, affected];
        }
    };
    return { sequelize, calls, committed: () => committed, final: () => calls.at(-1).replacements };
}

const accepted = async () => ({ accepted: true, reference: 'accept_1234' });
function rejected(category) {
    return async () => { throw new DeliveryFailure(category); };
}

test('disabled without explicit transport and rejects an invalid retry policy before querying', async () => {
    assert.equal(await deliverNext({}), 'disabled');
    const f = fixture();
    await assert.rejects(deliverNext({ ...f, transport: accepted, policy: { maxAttempts: 0 } }), /Invalid outbox retry policy/);
    assert.equal(f.calls.length, 0);
});

test('no eligible record returns idle', async () => {
    const f = fixture({ available: false });
    assert.equal(await deliverNext({ ...f, transport: assert.fail }), 'idle');
});

test('acceptance follows claim commit and is recorded under the same claim token', async () => {
    const f = fixture();
    assert.equal(await deliverNext({ ...f, transport: async payload => {
        assert.equal(f.committed(), true);
        assert.deepEqual(payload, {
            paymentId: '10', invoiceId: '20', idempotencyKey: 'gateway-payment-confirmed:10'
        });
        return accepted();
    } }), 'sent');
    assert.match(f.calls[0].sql, /FOR UPDATE SKIP LOCKED/);
    assert.match(f.calls[1].sql, /last_attempt_at=CURRENT_TIMESTAMP/);
    assert.deepEqual(f.final(), ['sent', 'sent', 0, null, 'accept_1234', '10', f.calls[1].replacements[0]]);
});

test('known non-acceptance retries with bounded exponential delay and exhausts', async () => {
    const delays = [];
    for (let attempts = 0; attempts < MAX_ATTEMPTS; attempts++) {
        const f = fixture({ attempts });
        assert.equal(await deliverNext({ ...f, transport: rejected('not_accepted') }),
            attempts === MAX_ATTEMPTS - 1 ? 'failed' : 'retry');
        delays.push(f.final()[2]);
        assert.equal(f.final()[3], 'not_accepted');
    }
    assert.deepEqual(delays, [60, 120, 240, 480, 0]);
});

test('recipient rejection is permanent and failure never persists an exception message', async () => {
    const permanent = fixture();
    assert.equal(await deliverNext({ ...permanent, transport: rejected('recipient_rejected') }), 'failed');
    assert.equal(permanent.final()[3], 'recipient_rejected');

    const unknown = fixture();
    assert.equal(await deliverNext({ ...unknown, transport: async () => {
        throw new Error('aliased-address@example.invalid private error');
    } }), 'failed');
    assert.equal(unknown.final()[3], 'acceptance_unknown');
    assert.doesNotMatch(JSON.stringify(unknown.calls), /aliased-address/);
});

test('ambiguous timeout, unconfirmed success and expired claims stop without safe deduplication', async () => {
    const transport = (_, { signal }) => new Promise(resolve => {
        signal.addEventListener('abort', () => resolve(), { once: true });
    });
    for (const deduplicates of [false, true]) {
        const f = fixture();
        assert.equal(await deliverNext({ ...f, transport, deduplicates, policy: { timeoutMs: 5 } }),
            deduplicates ? 'retry' : 'failed');
        assert.equal(f.final()[3], 'acceptance_unknown');
    }

    const unconfirmed = fixture();
    assert.equal(await deliverNext({ ...unconfirmed, transport: async () => undefined }), 'failed');
    const expired = fixture({ status: 'processing', attempts: 1 });
    assert.equal(await deliverNext({ ...expired, transport: assert.fail, deduplicates: 'false' }), 'failed');
    assert.deepEqual(expired.final(), ['acceptance_unknown', '10']);
});

test('lost lease cannot acknowledge another worker or report acceptance', async () => {
    const f = fixture({ affected: 0 });
    assert.equal(await deliverNext({ ...f, transport: accepted }), 'lease_lost');
    assert.match(f.calls.at(-1).sql, /claim_token=\?/);
});

test('malformed acceptance reference is not persisted', async () => {
    const f = fixture();
    assert.equal(await deliverNext({ ...f, transport: async () => ({
        accepted: true, reference: 'secret@example.invalid'
    }) }), 'sent');
    assert.equal(f.final()[4], null);
});

function paidOrder() {
    const terms = { subtotal: '100.00', discount_amount: '10.00', tax_amount: '5.00', shipping_amount: '15.00', total_amount: '110.00' };
    return {
        ...terms, id: '1', invoice_number: 'SWI-1', customer_id: '9', customer_email: 'fixture@example.invalid',
        order_number: 'SWO-1', payment_status: 'paid', order_type: 'online',
        invoices: [{ ...terms, id: '20', invoice_number: 'SWI-1', order_id: '1', customer_id: '9',
            status: 'paid', paid_amount: '110.00', balance_amount: '0.00' }],
        payments: [{ id: '10', order_id: '1', amount: '110.00', payment_method: 'card', payment_status: 'paid' }]
    };
}

function invoiceFixture(order = paidOrder(), customer = {
    id: '9', is_active: true, email_verified_at: new Date(), email: 'fixture@example.invalid'
}) {
    const f = fixture();
    return {
        ...f,
        models: { sequelize: f.sequelize, Payment: { findByPk: async () => order.payments[0] },
            Customer: { findByPk: async () => customer } },
        loadOrder: async () => order,
        checkOutcome: async () => ({ gatewayStatus: 'confirmed', reconciliationRequired: false })
    };
}

test('invalid, missing, changed, unverified and unrelated recipients never render or deliver', async () => {
    const cases = [
        [invoiceFixture({ ...paidOrder(), customer_email: null }), 'recipient_invalid'],
        [invoiceFixture({ ...paidOrder(), customer_email: 'invalid address' }), 'recipient_invalid'],
        [invoiceFixture(paidOrder(), { id: '9', is_active: true, email: 'new@example.invalid',
            email_verified_at: new Date() }), 'recipient_changed'],
        [invoiceFixture(paidOrder(), { id: '8', is_active: true, email: 'fixture@example.invalid',
            email_verified_at: new Date() }), 'recipient_changed'],
        [invoiceFixture(paidOrder(), { id: '9', is_active: true, email: 'fixture@example.invalid' }), 'recipient_changed']
    ];
    for (const [f, category] of cases) {
        assert.equal(await deliverNextPaidInvoice({ ...f, render: assert.fail, transport: assert.fail }), 'failed');
        assert.equal(f.final()[3], category);
    }
});

test('invoice identity and terms are required before rendering, and document failures retry', async () => {
    const order = paidOrder();
    order.invoices[0].status = 'draft';
    const unpaid = invoiceFixture(order);
    assert.equal(await deliverNextPaidInvoice({ ...unpaid, render: assert.fail, transport: assert.fail }), 'failed');
    assert.equal(unpaid.final()[3], 'financial_state_conflict');

    const invalidTerms = paidOrder();
    invalidTerms.shipping_amount = invalidTerms.invoices[0].shipping_amount = '14.00';
    const inconsistent = invoiceFixture(invalidTerms);
    assert.equal(await deliverNextPaidInvoice({ ...inconsistent, render: assert.fail, transport: assert.fail }), 'failed');
    assert.equal(inconsistent.final()[3], 'financial_state_conflict');

    const unavailable = invoiceFixture();
    assert.equal(await deliverNextPaidInvoice({ ...unavailable, loadOrder: async () => { throw Error('DB unavailable'); },
        render: assert.fail, transport: assert.fail }), 'retry');
    assert.equal(unavailable.final()[3], 'preparation_failed');

    const pdfError = invoiceFixture();
    assert.equal(await deliverNextPaidInvoice({ ...pdfError, render: async () => { throw new Error('internal'); },
        transport: assert.fail }), 'retry');
    assert.equal(pdfError.final()[3], 'render_failed');

    const wrongDocument = invoiceFixture();
    assert.equal(await deliverNextPaidInvoice({ ...wrongDocument, render: async () => ({
        documentStatus: 'final', invoiceNumber: 'SWI-someone-else', contentType: 'application/pdf',
        content: Buffer.from('%PDF-fixture')
    }), transport: assert.fail }), 'retry');
    assert.equal(wrongDocument.final()[3], 'document_unavailable');
});

test('recipient and payment are rechecked after invoice rendering and before handoff', async () => {
    for (const category of ['recipient_changed', 'financial_state_conflict']) {
        const order = paidOrder();
        const customer = { id: '9', is_active: true, email_verified_at: new Date(), email: order.customer_email };
        const f = invoiceFixture(order, customer);
        assert.equal(await deliverNextPaidInvoice({ ...f, render: async () => {
            if (category === 'recipient_changed') customer.email = 'new@example.invalid';
            else order.payments[0].payment_status = 'pending';
            return { documentStatus: 'final', invoiceNumber: 'SWI-1', contentType: 'application/pdf',
                content: Buffer.from('%PDF-fixture') };
        }, transport: assert.fail }), 'failed');
        assert.equal(f.final()[3], category);
    }
});

test('supervised worker requires explicit transport and finishes the claimed event at shutdown', async () => {
    assert.equal(await runPaidInvoiceWorker({}), 'disabled');
    await assert.rejects(runPaidInvoiceWorker({ transport: assert.fail }), /Invalid outbox worker configuration/);
    const f = invoiceFixture();
    const shutdown = new AbortController();
    assert.equal(await runPaidInvoiceWorker({
        ...f, signal: shutdown.signal, render: async () => ({
            documentStatus: 'final', invoiceNumber: 'SWI-1', contentType: 'application/pdf',
            content: Buffer.from('%PDF-fixture')
        }),
        transport: async () => {
            shutdown.abort();
            return accepted();
        }
    }), 'stopped');
    assert.equal(f.final()[0], 'sent');
});

test('production-shaped claim scopes live rows and never replays uncertain SMTP', async () => {
    const { liveEnv, identity } = require('./fixtures/payableLiveFixture');
    const original = process.env;
    process.env = liveEnv();
    try {
        const calls = [];
        const tx = {};
        let final;
        const db = {
            async transaction(fn) { return fn(tx); },
            async query(sql, options) {
                calls.push({ sql, options });
                if (sql.includes('CURRENT_USER')) return [[identity], {}];
                if (sql.includes('SELECT payment_id')) {
                    assert.match(sql, /a.environment='live'/);
                    assert.match(sql, /a.provenance='live_provider'/);
                    return [{ payment_id: '10', invoice_id: '20', attempts: 1, status: 'pending' }];
                }
                if (sql.includes('sent_at=IF')) {
                    final = options.replacements;
                    assert.equal(options.transaction, tx);
                    return [undefined, 1];
                }
                return [];
            }
        };
        tx.sequelize = db;
        assert.equal(await deliverNext({
            sequelize: db, liveOnly: true, deduplicates: true,
            transport: async () => { throw new Error('Unknown acceptance'); }
        }), 'failed');
        assert.equal(final[3], 'acceptance_unknown');
        assert.equal(calls.filter(call => call.sql.includes('CURRENT_USER')).length, 3);
    } finally {
        process.env = original;
    }
});
