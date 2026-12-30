'use strict';

const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const {
    prepareReservations, reacquireReservations, consumeReservations, releaseReservations
} = require('../../services/gatewayStockReservationService');

module.exports = async function verify({ models, origin, request, address, account, products, combo, config, five, fiveConfig, setStock, diagnostic }) {
    const { sequelize } = models;
    const inTransaction = work => sequelize.transaction(transaction => work(transaction));
    const api = (path, options) => request('POST', path, { origin, ...options });
    await setStock(combo.offer, 8);
    const [first, second] = products;
    await models.ItemPaymentPrice.create({ item_id: first.item.id, variant_id: first.variant.id,
        payment_method: 'card', price: '4500.00' });
    await models.PrepaidDeliverySetting.create({ id: 1, colombo_first_kg_charge: 40,
        outside_colombo_first_kg_charge: 100, additional_kg_charge: 20 });
    const gateway = await simulatedGateway(models);

    const allocations = await models.ComboStockAllocation.findAll({
        where: { combo_offer_id: combo.offer.id }
    });
    const read = async product => {
        const stock = await models.InventoryStock.findByPk(product.stock.id);
        const allocation = await models.ComboStockAllocation.findOne({
            where: { combo_offer_id: combo.offer.id, stock_id: stock.id }
        });
        return [Number(stock.quantity_on_hand), Number(stock.quantity_reserved), Number(allocation.available_quantity)];
    };
    const own = product => ({ item_id: product.item.id, variant_id: product.variant.id, quantity: 1 });
    const options = { ...address, payment_method: 'card', billing_same_as_shipping: true };
    const createGuest = async (selection, ordinary) => {
        const session = ordinary && await api('/guest-checkout/session', { data: ordinary, status: 201 });
        const added = await api('/store/combo-offers/cart/guest', { guestToken: session?.token, data: selection });
        return session?.token ?? added.token;
    };
    const placeGuest = async guestToken => {
        const quote = (await api('/guest-checkout/quote', { guestToken, data: options })).data;
        const key = randomUUID();
        const data = { ...options, quotation_fingerprint: quote.quotation_fingerprint };
        const placed = (await api('/guest-checkout', { guestToken, key, data, status: 201 })).data;
        assert.equal((await api('/guest-checkout', { guestToken, key, data })).data.order.id, placed.order.id);
        assert.equal(Number(placed.order.total_amount), quote.total_amount);
        assert.equal(Number((await models.Invoice.findOne({ where: { order_id: placed.order.id } })).total_amount), quote.total_amount);
        assert.equal(Number((await models.Payment.findOne({ where: { order_id: placed.order.id } })).amount), quote.total_amount);
        return placed.order;
    };

    const beforeFirst = await read(first);
    const beforeSecond = await read(second);
    const guest = await placeGuest(await createGuest(config, own(first)));
    const attempt = await gateway.fixture(guest);
    const failure = await gateway.evidence(attempt, '2');
    assert.equal((await gateway.service.settle(failure)).status, 'provider_attempt_failed');
    const convertedFirst = [beforeFirst[0], beforeFirst[1] + 3, beforeFirst[2] - 2];
    const convertedSecond = [beforeSecond[0], beforeSecond[1] + 2, beforeSecond[2] - 2];
    assert.deepEqual(await read(first), convertedFirst);
    assert.deepEqual(await read(second), convertedSecond);
    diagnostic(JSON.stringify({ guestOrderTotal: guest.total_amount, sharedStockBefore: beforeFirst, sharedStockReserved: convertedFirst }));
    const rows = async order => (await sequelize.query(`SELECT * FROM combo_card_reservation_components
        WHERE order_id = :id ORDER BY order_item_id`, { replacements: { id: order.id } }))[0];
    assert.equal((await rows(guest)).length, 2);
    assert.equal(new Set((await rows(guest)).map(row => String(row.location_id))).size, 1);
    assert.equal(await models.InventoryStockMovement.count({ where: { reference_type: 'order', reference_id: guest.id } }), 0);

    // Throw after all stock writes to verify that the caller transaction rolls back the entire transition.
    await assert.rejects(inTransaction(async transaction => {
        assert.equal(await releaseReservations({ models, order: guest, transaction, requireComplete: true }), null);
        throw new Error('Fixture rollback');
    }), /Fixture rollback/);
    assert.deepEqual(await read(first), convertedFirst);

    const location = await models.InventoryLocation.findByPk(first.stock.location_id);
    await location.update({ is_active: false });
    const disputed = await gateway.service.recoverTerminalFailure(failure, 1);
    assert.equal(disputed.status, 'needs_reconciliation');
    assert.equal(disputed.reason, 'COMBO_ALLOCATION_RECONCILIATION_REQUIRED');
    assert.deepEqual(await read(first), convertedFirst);
    await location.update({ is_active: true });

    assert.equal((await gateway.service.recoverTerminalFailure(failure, 1)).status, 'released');
    assert.equal((await gateway.service.recoverTerminalFailure(failure, 1)).alreadyReleased, true);
    assert.equal((await gateway.service.settle(await gateway.evidence(attempt, '1'))).status, 'needs_reconciliation');
    assert.deepEqual(await read(first), beforeFirst);
    assert.deepEqual(await read(second), beforeSecond);
    assert.ok((await rows(guest)).every(row => row.status === 'released'));
    await setStock(combo.offer, 1);
    assert.equal(await inTransaction(transaction => prepareReservations({ models, order: guest, transaction, allowReleased: true })),
        'COMBO_ALLOCATION_RECONCILIATION_REQUIRED');
    await setStock(combo.offer, 8);

    await inTransaction(async transaction => {
        const prepared = await prepareReservations({ models, order: guest, transaction, allowReleased: true });
        assert.ok(Array.isArray(prepared), String(prepared));
        await reacquireReservations({ models, prepared, transaction });
    });
    assert.deepEqual(await read(first), convertedFirst);
    assert.ok((await rows(guest)).every(row => row.status === 'reserved' && row.conversion_number === 2));
    assert.equal(await inTransaction(transaction => consumeReservations({ models, order: guest, transaction })), null);
    assert.deepEqual(await read(first), [beforeFirst[0] - 3, beforeFirst[1], beforeFirst[2] - 2]);
    assert.deepEqual(await read(second), [beforeSecond[0] - 2, beforeSecond[1], beforeSecond[2] - 2]);
    assert.ok((await rows(guest)).every(row => row.status === 'consumed'));
    diagnostic(JSON.stringify({ sharedStockConsumed: await read(first) }));
    assert.equal(await inTransaction(transaction => consumeReservations({ models, order: guest, transaction })), 'STOCK_RESERVATION_STATE_CONFLICT');

    const { token, customer } = await account('CARD-COMBO');
    const saved = await models.CustomerAddress.create({ ...address, customer_id: customer.id, is_default: true });
    await combo.offer.reload();
    await api('/store/combo-offers/cart/customer', { token, data: { ...config, revision: combo.offer.revision, quantity: 1 } });
    const cart = await models.Cart.findOne({ where: { customer_id: customer.id, status: 'active' } });
    const data = { cart_id: cart.id, address_id: saved.id, payment_method: 'card' };
    const { quote } = await api('/customer-checkout/quote', { token, data });
    const purchased = await api('/customer-checkout', { token, key: randomUUID(), status: 201,
        data: { ...data, quotation_fingerprint: quote.quotation_fingerprint } });
    assert.equal(Number(purchased.order.total_amount), quote.total_amount);
    assert.equal((await rows(purchased.order)).length, 2);
    const { checkoutTermsMatch } = require('../../services/gatewayReplacement');
    const registeredOrder = await models.Order.findByPk(purchased.order.id);
    assert.equal(await inTransaction(transaction => checkoutTermsMatch({ models, order: registeredOrder, transaction })), true);
    const successful = await gateway.fixture(purchased.order);
    const digest = await gateway.evidence(successful, '1');
    assert.equal((await gateway.service.settle(digest)).status, 'settled');
    assert.equal((await gateway.service.settle(digest)).alreadySettled, true);
    assert.equal((await gateway.service.settle(await gateway.evidence(successful, '2'))).status, 'needs_reconciliation');
    assert.equal((await models.Payment.findByPk(successful.payment_id)).payment_status, 'paid');
    const invoice = await models.Invoice.findOne({ where: { order_id: purchased.order.id } });
    assert.equal(invoice.status, 'paid');
    const [[{ count }]] = await sequelize.query('SELECT COUNT(*) count FROM gateway_payment_outbox WHERE invoice_id = ?',
        { replacements: [invoice.id] });
    assert.equal(Number(count), 1);
    diagnostic(JSON.stringify({ registeredOrderTotal: purchased.order.total_amount, paidInvoiceTotal: invoice.total_amount, outboxRecords: Number(count) }));
    assert.ok(allocations.length >= 2);
    await five.offer.reload();

    if (five.offer.status === 'active') {
        await setStock(five.offer, 5);
        const guestToken = await createGuest(fiveConfig);
        await api('/store/combo-offers/cart/guest', {
            guestToken, data: { ...config, revision: combo.offer.revision, quantity: 1 }
        });
        const configured = await placeGuest(guestToken);
        assert.equal((await rows(configured)).length, 7);
        assert.equal(new Set((await rows(configured)).map(row => String(row.location_id))).size, 1);
        assert.equal((await gateway.service.settle(await gateway.evidence(await gateway.fixture(configured), '1'))).status, 'settled');
    }

    // One general unit remains on a row with dedicated stock. Concurrent card
    // checkouts may consume only one general unit plus the combo's dedicated units.
    const { readStockAvailability } = require('../../services/stockAvailability');
    const stock = await models.InventoryStock.findByPk(first.stock.id);
    const competingStocks = await models.InventoryStock.findAll({ where: { variant_id: first.variant.id } });
    const otherBalances = (await readStockAvailability(models, competingStocks)).filter(row => String(row.stock.id) !== String(stock.id));
    const originals = otherBalances.map(row => row.stock.quantity_on_hand);
    for (const row of otherBalances) {
        await row.stock.update({ quantity_on_hand: Number(row.reserved + row.allocated) / 1000 });
    }
    const [balance] = await readStockAvailability(models, [stock]);
    const originalPhysical = stock.quantity_on_hand;
    await stock.update({ quantity_on_hand: Number(balance.reserved + balance.allocated + 1000n) / 1000 });
    const sessions = await Promise.all([1, 2].map(() => api('/guest-checkout/session', { data: own(first), status: 201 })));
    const requests = await Promise.all(sessions.map(async ({ token: guestToken }) => {
        const quote = (await api('/guest-checkout/quote', { guestToken, data: options })).data;
        return { guestToken, key: randomUUID(), data: { ...options, quotation_fingerprint: quote.quotation_fingerprint } };
    }));
    const comboToken = await createGuest({ ...config, revision: combo.offer.revision, quantity: 1 });
    const attempts = await Promise.allSettled([
        ...requests.map(body => api('/guest-checkout', { ...body, status: 201 })),
        placeGuest(comboToken)
    ]);
    assert.equal(attempts[2].status, 'fulfilled', String(attempts[2].reason));
    assert.equal(attempts.slice(0, 2).filter(result => result.status === 'fulfilled').length, 1);
    const rejected = attempts.slice(0, 2).find(result => result.status === 'rejected');
    assert.equal(rejected.reason.actual, 409);
    await stock.reload();
    const [final] = await readStockAvailability(models, [stock]);
    assert.equal(final.available, 0n);
    assert.equal(final.valid, true);
    assert.equal(final.reserved, balance.reserved + 2000n);
    assert.equal(final.allocated, balance.allocated - 1000n);
    const ordinary = attempts.slice(0, 2).find(result => result.status === 'fulfilled').value.data.order;
    await inTransaction(transaction => releaseReservations({ models, order: ordinary, transaction, requireComplete: true }));
    await stock.update({ quantity_on_hand: Number(final.reserved + final.allocated - 1000n) / 1000 });
    assert.equal(await inTransaction(transaction => prepareReservations({ models, order: ordinary, transaction, allowReleased: true })),
        'STOCK_RESERVATION_BALANCE_CONFLICT');
    await stock.update({ quantity_on_hand: originalPhysical });
    await inTransaction(async transaction => {
        const prepared = await prepareReservations({ models, order: ordinary, transaction, allowReleased: true });
        assert.ok(Array.isArray(prepared), String(prepared));
        await reacquireReservations({ models, prepared, transaction });
    });
    for (const [index, row] of otherBalances.entries()) {
        await row.stock.update({ quantity_on_hand: originals[index] });
    }
    const fallbackEvents = async order => (await sequelize.query(`SELECT e.*
        FROM combo_card_general_release_events e
        JOIN combo_card_reservation_components c ON c.order_item_id = e.order_item_id
        WHERE c.order_id = ?`, { replacements: [order.id] }))[0];
    for (const scenario of ['inactive', 'disabled variant', 'archived']) {
        await combo.offer.reload();
        const fallbackOrder = await placeGuest(await createGuest({ ...config, revision: combo.offer.revision, quantity: 1 }));
        const fallbackAttempt = await gateway.fixture(fallbackOrder);
        const terminal = await gateway.evidence(fallbackAttempt, '2');
        await combo.offer.update({ status: 'inactive' });
        const selected = await models.ComboOfferItemVariant.findOne({
            where: { combo_offer_id: combo.offer.id, variant_id: first.variant.id }
        });
        if (scenario === 'disabled variant') {
            await selected.update({ is_enabled: false });
            await combo.offer.update({ status: 'active' });
        }
        if (scenario === 'archived') await combo.offer.update({ status: 'archived', archived_at: new Date() });
        const held = await read(first);
        const heldSecond = await read(second);
        await assert.rejects(inTransaction(async transaction => {
            assert.equal(await releaseReservations({ models, order: fallbackOrder, transaction, requireComplete: true,
                allowGeneralRelease: true }), null);
            throw new Error('Fallback rollback');
        }), /Fallback rollback/);
        assert.deepEqual(await read(first), held);
        assert.equal((await fallbackEvents(fallbackOrder)).length, 0);
        const competingRelease = scenario === 'inactive'
            ? inTransaction(transaction => releaseReservations({ models, order: ordinary, transaction, requireComplete: true }))
            : Promise.resolve(null);
        const [outcomes, ordinaryRelease] = await Promise.all([
            Promise.all([1, 2].map(() => gateway.service.recoverTerminalFailure(terminal, 1))),
            competingRelease
        ]);
        assert.equal(ordinaryRelease, null);
        const remainingReserved = held[1] - (scenario === 'inactive' ? 2 : 1);
        assert.ok(outcomes.every(result => result.status === 'released'));
        assert.equal(outcomes.filter(result => result.alreadyReleased).length, 1);
        assert.deepEqual(await read(first), [held[0], remainingReserved, held[2]]);
        const restored = scenario === 'disabled variant' ? 1 : 0;
        assert.deepEqual(await read(second), [heldSecond[0], heldSecond[1] - 1, heldSecond[2] + restored]);
        const audit = await fallbackEvents(fallbackOrder);
        assert.equal(audit.length, scenario === 'disabled variant' ? 1 : 2);
        assert.ok(audit.every(event => Number(event.quantity) === 1));
        assert.equal(await models.InventoryStockMovement.count({
            where: { reference_type: 'order', reference_id: fallbackOrder.id }
        }), 0);
        assert.equal((await gateway.service.settle(await gateway.evidence(fallbackAttempt, '1'))).status, 'needs_reconciliation');
        assert.deepEqual(await read(first), [held[0], remainingReserved, held[2]]);
        if (scenario !== 'archived') {
            await combo.offer.update({ status: 'inactive' });
            if (scenario === 'disabled variant') await selected.update({ is_enabled: true });
            await combo.offer.update({ status: 'active' });
            assert.equal(await inTransaction(transaction => prepareReservations({
                models, order: fallbackOrder, transaction, allowReleased: true
            })), 'COMBO_ALLOCATION_RECONCILIATION_REQUIRED');
        }
    }
    await assert.rejects(sequelize.query('UPDATE combo_card_general_release_events SET quantity = quantity'),
        /Combo card release history is append-only/);
    await assert.rejects(require('../../migrations/20261217170000-create-combo-card-general-release-events')
        .down(sequelize.getQueryInterface()), /Preserve combo card general release history/);
    await assert.rejects(require('../../migrations/20261217167000-create-combo-card-reservation-components')
        .down(sequelize.getQueryInterface()), /Preserve combo card reservation history/);
};

async function simulatedGateway(models) {
    const { sequelize, GatewayPaymentAttempt } = models;
    const { verifyDisposableDatabase } = require('../../services/comboCheckoutGate');
    await verifyDisposableDatabase(sequelize);
    const qi = sequelize.getQueryInterface();
    for (const name of ['20261210190000-create-gateway-payment-evidence', '20261210220000-create-gateway-reconciliation',
        '20261211010000-create-gateway-invoice-records', '20261211130000-create-gateway-recovery-audit']) {
        await require(`../../migrations/${name}`).up(qi);
    }
    const env = {
        NODE_ENV: 'test', PAYABLE_ENABLED: 'true', PAYABLE_ENVIRONMENT: 'sandbox',
        PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true', PAYABLE_BASE_URL: 'https://sandboxipgpayment.payable.lk', PAYABLE_CURRENCY: 'LKR',
        PAYABLE_ORIGIN_DOMAIN: 'https://shop.example', PAYABLE_RETURN_URL: 'https://shop.example/return',
        PAYABLE_WEBHOOK_URL: 'https://shop.example/payment', PAYABLE_REFUND_WEBHOOK_URL: 'https://shop.example/refund',
        PAYABLE_MERCHANT_KEY: 'fixture-merchant', PAYABLE_MERCHANT_TOKEN: 'fixture-token',
        PAYABLE_BUSINESS_KEY: 'fixture-business', PAYABLE_BUSINESS_TOKEN: 'fixture-business-token'
    };
    const { createGatewayPaymentEvidence } = require('../../services/gatewayPaymentEvidenceService');
    const ingestion = createGatewayPaymentEvidence({ sequelize, env });
    const { createGatewaySettlement } = require('proxyquire').noCallThru()('../../services/gatewaySettlementService', {
        './gatewayDisposableDatabase': { assertDisposableDatabase: verifyDisposableDatabase, isolatedLiveAllowed: () => false }
    });
    const service = createGatewaySettlement({ models, env, verifyTerminalFailure: async digest => ({
        digest, outcome: 'irreversible_failure', reference: 'fixture-independent-confirmation'
    }) });
    const sha512 = value => createHash('sha512').update(value).digest('hex').toUpperCase();
    return {
        service,
        async fixture(order) {
            const payment = await models.Payment.findOne({ where: { order_id: order.id } });
            return GatewayPaymentAttempt.create({
                provider: 'payable', environment: 'sandbox', provenance: 'payable_sdk_sandbox',
                order_id: order.id, payment_id: payment.id, merchant_invoice_ref: randomUUID(),
                expected_amount: payment.amount, currency: 'LKR', status: 'awaiting_payment'
            });
        },
        async evidence(attempt, statusCode) {
            const signed = { merchantKey: env.PAYABLE_MERCHANT_KEY, payableOrderId: `fixture-order-${attempt.id}`,
                payableTransactionId: `fixture-payment-${attempt.id}`, payableAmount: attempt.expected_amount,
                payableCurrency: 'LKR', invoiceNo: attempt.merchant_invoice_ref, statusCode };
            signed.checkValue = sha512([...Object.values(signed), sha512(env.PAYABLE_MERCHANT_TOKEN)].join('|'));
            return (await ingestion.ingest(signed)).digest;
        }
    };
}

module.exports.simulatedGateway = simulatedGateway;
