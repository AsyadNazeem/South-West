'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { writeFile } = require('node:fs/promises');
const { Sequelize, DataTypes } = require('sequelize');
const express = require('express');
const bcrypt = require('bcryptjs');
const { createScenario, env } = require('./fixtures/gatewayCheckoutScenario');
const { createGatewaySettlement } = require('../services/gatewaySettlementService');
const { deliverNextPaidInvoice, DeliveryFailure } = require('../services/gatewayPaymentOutbox');

test('gateway checkout routes through settlement on disposable MySQL', {
    skip: !process.env.PG6_TEST_SOCKET
}, async t => {
    const socketPath = process.env.PG6_TEST_SOCKET;
    const database = process.env.PG6_TEST_DATABASE;
    assert.match(socketPath, /^\/tmp\/sw-pg6-db\.[A-Za-z0-9]+\/mysql\.sock$/);
    process.chdir(require('node:path').dirname(socketPath));
    process.env.UPLOAD_ROOT = process.cwd();
    const options = { database, username: 'root', password: '', dialect: 'mysql',
        dialectOptions: { socketPath }, timezone: '+05:30', logging: false };
    const connection = new Sequelize(database, 'root', '', options);
    t.after(() => connection.close());
    const scenario = await createScenario(connection);
    await assert.rejects(createScenario(connection, { ...process.env, NODE_ENV: 'production' }), /authorization/);
    await assert.rejects(createScenario(connection, { ...process.env, APP_ENV: 'staging' }), /authorization/);
    await assert.rejects(createScenario(connection, { ...process.env, PG6_TEST_DATABASE: 'south_west' }), /authorization/);
    await assert.rejects(createScenario(connection, { ...process.env, PAYABLE_MERCHANT_KEY: 'unexpected' }), /authorization/);
    await assert.rejects(createScenario(connection, { ...process.env, GATEWAY_DISPOSABLE_TEST_RUNNER: 'false' }), /authorization/);

    // Route modules bind their data sources at import time. Wire only this test process.
    const config = require('../config/sequelize-config');
    config.test = options;
    process.env.CUSTOMER_JWT_SECRET = 'gateway-isolated-checkout-customer-fixture-key';
    process.env.JWT_SECRET = 'gateway-isolated-checkout-admin-fixture-key';
    const models = require('../models');
    const databaseModule = require.resolve('../config/database');
    require.cache[databaseModule] = { id: databaseModule, loaded: true, exports: models.sequelize };
    const availability = require('../config/paymentAvailability');
    for (const method of ['isPaymentMethodEnabled', 'isPaymentQuoteEnabled']) {
        const original = availability[method];
        availability[method] = (...args) => args[0] === 'card' || original(...args);
    }
    let exerciseCheckoutEmails = false;
    const checkoutEmails = [];
    require('../config/sandboxEmailGate').sandboxEmailsDisabled =
        () => !exerciseCheckoutEmails;

    t.mock.method(require('nodemailer'), 'createTransport', () => {
        throw new Error('Real SMTP is forbidden in disposable tests');
    });

    const emailService = require('../services/emailService');
    t.mock.method(emailService, 'sendOrderConfirmationEmail', async details => {
        checkoutEmails.push('customer:' + details.paymentMethod);
    });
    t.mock.method(emailService, 'sendAdminNewOrderEmail', async details => {
        checkoutEmails.push('admin:' + details.paymentMethod);
    });
    t.after(() => models.sequelize.close());
    await models.sequelize.sync();
    const q = models.sequelize.getQueryInterface();
    for (const migration of [
        '20261204120000-create-product-url-history',
        '20261210180000-create-gateway-lifecycle',
        '20261210190000-create-gateway-payment-evidence',
        '20261210200000-create-gateway-refund-evidence',
        '20261210210000-create-gateway-recovery-tokens',
        '20261210220000-create-gateway-reconciliation',
        '20261211010000-create-gateway-invoice-records',
        '20261211130000-create-gateway-recovery-audit',
        '20261212143000-create-order-stock-reservations',
        '20261215100000-add-gateway-outbox-delivery-metadata',
        '20261215110000-create-gateway-refund-requests',
        '20261215120000-add-gateway-notification-manual-retry',
        '20261215130000-add-payable-direct-attempt-provenance'
    ]) {
        await require('../migrations/' + migration).up(q, DataTypes);
    }

    const auth = require('../middleware/customerAuthMiddleware');
    const app = express();
    // Keep real limiter behaviour while giving distinct synthetic guests distinct addresses.
    app.set('trust proxy', 'loopback');
    app.use(express.json({
        verify(req, res, buffer, encoding) {
            if (req.path === '/gateway/webhooks/payment') {
                req.payableRawBody = buffer;
                req.payableBodyEncoding = encoding;
            }
        }
    }));
    for (const [path, module] of [
        ['customer-auth', 'customerAuthRoutes'], ['customer-cart', 'customerCartRoutes'],
        ['customer-checkout', 'customerCheckoutRoutes'], ['guest-checkout', 'guestCheckoutRoutes'],
        ['customer-orders', 'customerOrderRoutes'], ['auth', 'authRoutes'],
        ['orders', 'orderRoutes'], ['payments', 'paymentRoutes'], ['invoices', 'invoiceRoutes'],
        ['store/products', 'storeProductRoutes']
    ]) app.use('/' + path, require('../routes/' + module));
    const routers = require('../services/gatewayRouterFactory').createGatewayRouters({
        env, models, customerAuth: auth, testTransport: scenario.transport
    });
    app.use('/gateway', routers.customer);
    const replacementApprovals = new Map();
    const retryRouters = require('../services/gatewayRouterFactory').createGatewayRouters({
        env, models, customerAuth: auth, testTransport: scenario.transport,
        verifySyntheticReplacement: async ({ attemptId, digest, status }) =>
            replacementApprovals.get(digest) === attemptId + ':' + status
    });
    app.use('/gateway-retry', retryRouters.customer);
    app.use('/gateway-admin', require('../routes/gatewayAdminRoutes').createGatewayAdminRouter({
        enabled: true, authenticate: require('../middleware/authMiddleware'),
        requirePermission: require('../middleware/requirePermission').requirePermission,
        service: require('../services/gatewayAdminService').createGatewayAdmin({
            models, env: { ...env, PAYABLE_RETURN_URL: 'https://fixture.invalid/result?token=not-public' }
        })
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = 'http://127.0.0.1:' + server.address().port;
    const fetchLocal = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (url, options) => {
        assert.equal(new URL(url).origin, base, 'Provider network access is forbidden');
        return fetchLocal(url, { ...options, redirect: 'error' });
    });
    async function request(path, { body, headers, status = 200 } = {}) {
        const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
            signal: AbortSignal.timeout(15000),
            headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
        const data = await response.json();
        assert.ok([status].flat().includes(response.status),
            path + ': HTTP ' + response.status + ' ' + (data.message || data.code || ''));
        return data;
    }
    const district = await models.DeliveryDistrict.create({ district_name: 'Colombo', status: 1 });
    const area = await models.DeliveryArea.create({ district_id: district.id, area_name: 'Fixture',
        first_kg_charge: 40, additional_kg_charge: 20, status: 1 });
    await models.PrepaidDeliverySetting.create({ id: 1, colombo_first_kg_charge: 30 });
    await models.StockConfirmationSetting.create({ id: 1, enabled: false, primary_phone: '' });
    const location = await models.InventoryLocation.create({
        code: 'TEST', name: 'Fixture online', location_type: 'online'
    });
    const item = await models.sequelize.transaction(transaction =>
        models.Item.create({ item_code: 'TEST', item_name: 'Fixture product',
            public_id: randomUUID(), slug: 'fixture-product', shipping_weight: 0.5, shipping_weight_unit: 'kg' },
        { transaction }));
    const variant = await models.ItemVariant.create({ item_id: item.id, variant_sku: 'FIXTURE', variant_name: 'Fixture' });
    const product = { item_id: item.id, variant_id: variant.id };
    await writeFile('fixture-product.png', Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK14AAAAASUVORK5CYII=', 'base64'));
    await models.ItemImage.create({ item_id: item.id, file_name: 'fixture-product.png',
        file_path: 'fixture-product.png', is_primary: true });
    await models.ItemPrice.create({ ...product, price: 100, price_type: 'selling', currency: 'LKR' });
    await models.ItemPaymentPrice.create({ ...product, price: 110, payment_method: 'card', currency: 'LKR' });
    const stock = await models.InventoryStock.create({ ...product, location_id: location.id, quantity_on_hand: 30 });
    await models.DiscountCampaign.create({ campaign_name: 'Fixture discount', target_type: 'all_products',
        discount_type: 'fixed_amount', discount_value: 10, start_date: new Date(Date.now() - 3600000),
        end_date: new Date(Date.now() + 3600000), status: 'active' });

    const address = { recipient_name: 'Fixture Buyer', phone: '0770000000', address_line_1: 'Fixture',
        city: 'Colombo', postal_code: '00100', area_id: area.id, district_id: district.id, country: 'Sri Lanka' };
    const email = 'registered@example.invalid';
    const password = 'fixture-passphrase';
    const customer = await models.Customer.create({ customer_code: 'TEST-REGISTERED', first_name: 'Fixture',
        last_name: 'Buyer', email, password_hash: await bcrypt.hash(password, 4), email_verified_at: new Date() });
    const saved = await models.CustomerAddress.create({ ...address, customer_id: customer.id });
    const login = await request('/customer-auth/login', { body: { identifier: email, password } });
    const registered = { Authorization: 'Bearer ' + login.token };
    const operator = await models.User.create({
        email: 'operator@example.invalid', password_hash: await bcrypt.hash(password, 4),
        email_verified_at: new Date()
    });
    const role = await models.Role.create({ name: 'Fixture operator' });
    for (const name of ['orders.view', 'payments.view', 'invoices.view']) {
        const permission = await models.Permission.create({ name, module: name.split('.')[0] });
        await role.addPermission(permission);
    }
    await operator.addRole(role);
    const operatorLogin = await request('/auth/login', { body: { email: operator.email, password } });
    const admin = { Authorization: 'Bearer ' + operatorLogin.data.token };
    const settlement = createGatewaySettlement({ models, env, simulateDirectApi: true });
    assert.throws(() => createGatewaySettlement({
        models, env: { ...env, NODE_ENV: 'development' }, simulateDirectApi: true
    }), /isolated test mode/);
    const guard = require('../services/gatewayFinancialGuard').createGatewayFinancialGuard({ models });
    const fulfillment = id => models.sequelize.transaction(async transaction => {
        const order = await models.Order.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
        return guard.inspect({ order, operation: 'fulfill', transaction });
    });
    const reports = require('../services/reportService');
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo',
        year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const sales = () => reports.getOnlineSalesSummary({ startDate: date, endDate: date });
    const digest = async frame => {
        // The route has already authenticated and persisted this frame.
        const [rows] = await models.sequelize.query(
            'SELECT event_digest FROM gateway_payment_evidence WHERE merchant_invoice_ref=? AND signed_check_value=?',
            { replacements: [frame.invoiceNo, frame.checkValue] });
        assert.equal(rows.length, 1);
        return rows[0].event_digest;
    };
    const callback = (frame, status = 200) => request('/gateway/webhooks/payment', { body: frame, status });
    async function catalogAvailability() {
        const { data } = await request('/store/products/' + item.id + '/variants');
        const offer = data.find(row => String(row.id) === String(variant.id));
        assert.equal(offer.payment_prices.card, 100);
        return offer.available_quantity;
    }

    async function prepare(kind, method = 'card', guestAddress, promoCode) {
        const guest = kind === 'guest';
        const prefix = guest ? '/guest-checkout' : '/customer-checkout';
        let headers, payload;
        if (guest) {
            const caller = guestAddress ? { 'X-Forwarded-For': guestAddress } : {};
            const session = await request(prefix + '/session', {
                status: 201, headers: caller, body: { ...product, quantity: 1 }
            });
            headers = { ...caller, 'X-Guest-Checkout-Token': session.token };
            payload = { ...address, customer_email: 'guest@example.invalid' };
        } else {
            await request('/customer-cart/items', { headers: registered, body: { ...product, quantity: 1 } });
            const cart = await models.Cart.findOne({ where: { customer_id: customer.id, status: 'active' } });
            headers = registered;
            payload = { cart_id: cart.id, address_id: saved.id };
        }
        payload.payment_method = method;
        payload.billing_same_as_shipping = true;
        if (promoCode) payload.promo_code = promoCode;
        const quoted = await request(prefix + '/quote', { headers, body: payload });
        const quote = guest ? quoted.data : quoted.quote;
        assert.equal(Number(quote.shipping_amount), method === 'card' ? 30 : 40);
        assert.equal(Number(quote.discount_amount), promoCode ? 15 : 10);
        assert.equal(Number(quote.subtotal), method === 'card' ? 110 : 100);
        assert.equal(Number(quote.total_amount), promoCode ? 125 : 130);
        const submit = await request(prefix, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, status: 201,
            body: { ...payload, quotation_fingerprint: quote.quotation_fingerprint } });
        const { id } = guest ? submit.data.order : submit.order;
        const route = '/gateway/' + (guest ? 'guest' : 'customer') + '/orders/' + id;
        return { id, headers, route };
    }

    async function prepareWithEmailCheck(kind, method = 'card') {
        checkoutEmails.length = 0;
        exerciseCheckoutEmails = true;
        let checkout;
        try {
            checkout = await prepare(kind, method);
        } finally {
            exerciseCheckoutEmails = false;
        }
        assert.deepEqual(checkoutEmails, method === 'card'
            ? [] : ['customer:cash', 'admin:cash']);
        return checkout;
    }

    for (const kind of ['registered', 'guest']) {
        await t.test(kind + ' card checkout settles once and processes the committed outbox', async () => {
            const before = Number((await stock.reload()).quantity_on_hand);
            assert.equal(await catalogAvailability(), before);
            const movementCount = await models.InventoryStockMovement.count();
            const { id, headers, route } = await prepareWithEmailCheck(kind);
            const order = await models.Order.findByPk(id);
            const payment = await models.Payment.findOne({ where: { order_id: id } });
            const invoice = await models.Invoice.findOne({ where: { order_id: id } });
            assert.equal(order.payment_status, 'unpaid');
            assert.equal(payment.payment_status, 'pending');
            assert.equal(invoice.status, 'draft');
            assert.equal((await fulfillment(id)).allowed, false);
            await request('/orders/' + id, { headers, status: 401 });
            const beforeAdmin = (await request('/orders/' + id, { headers: admin })).data;
            assert.equal(beforeAdmin.payment_status, 'unpaid');
            assert.equal(beforeAdmin.cardPaymentNotification, null);
            assert.equal(beforeAdmin.payments[0].payment_method, 'card');
            assert.equal(Number(invoice.balance_amount), 130);
            assert.equal(Number((await stock.reload()).quantity_on_hand), before);
            assert.equal(Number(stock.quantity_reserved), 1);
            assert.equal(await catalogAvailability(), before - 1);
            assert.equal((await sales()).rows.some(row => row.orderId === String(id)), false);
            assert.equal(await deliverNextPaidInvoice({ models, transport: assert.fail }), 'idle');
            const firstStatus = await request(route + '/status', { headers });
            assert.deepEqual(firstStatus.continuation, { action: 'dispatch_first', reason: 'FIRST_DISPATCH_AVAILABLE' });
            assert.equal(beforeAdmin.cardPaymentContinuation.action, 'dispatch_first');
            let recoveryHeaders;
            if (kind === 'guest') {
                const recovery = await request(route + '/recovery', { headers, body: {} });
                recoveryHeaders = { 'X-Gateway-Recovery-Token': recovery.recoveryToken };
                const recoveryStatus = await request('/gateway/recovery/orders/' + id + '/status', {
                    headers: recoveryHeaders
                });
                assert.deepEqual(recoveryStatus.continuation, { action: 'none', reason: 'RECOVERY_READ_ONLY' });
                await request('/gateway/recovery/orders/999999/status', { headers: recoveryHeaders, status: 404 });
                await request(route + '/session', { headers: recoveryHeaders, body: {}, status: 404 });
            }
            if (kind === 'registered') {
                await invoice.update({ shipping_amount: '31.00' });
                assert.equal((await request(route + '/status', { headers })).continuation.reason, 'ORDER_TERMS_REVIEW_REQUIRED');
                assert.equal((await request(route + '/session', { headers, body: {}, status: 409 })).code,
                    'ORDER_TERMS_REVIEW_REQUIRED');
                await invoice.update({ shipping_amount: '30.00' });
                await variant.update({ is_active: false });
                assert.equal((await request(route + '/status', { headers })).continuation.reason, 'RESERVED_STOCK_UNAVAILABLE');
                assert.equal((await request(route + '/session', { headers, body: {}, status: 409 })).code,
                    'RESERVED_STOCK_UNAVAILABLE');
                await variant.update({ is_active: true });
                assert.equal(await models.GatewayPaymentAttempt.count({ where: { order_id: id } }), 0);
            }
            const beforeDispatches = scenario.dispatches;
            const submissions = await Promise.all([1, 2].map(() =>
                request(route + '/session', { headers, body: {}, status: [200, 409] })
            ));
            const session = submissions.find(result => result.paymentPage);
            assert.ok(session);
            assert.equal(submissions.filter(result => result.code === 'PAYMENT_REVIEW_REQUIRED').length, 1);
            assert.equal(scenario.dispatches, beforeDispatches + 1);
            assert.match(session.paymentPage, /\/ipg\/sandbox\/\?uid=fixture-\d+$/);
            const attempt = await models.GatewayPaymentAttempt.findByPk(session.attemptId);
            assert.equal(attempt.provenance, 'synthetic_test');
            assert.equal(await models.GatewayPaymentAttempt.count({ where: { order_id: id } }), 1);
            assert.equal((await request(route + '/status?statusCode=1&status=SUCCESS', { headers })).paymentStatus, 'pending');
            for (const status of ['failed', 'cancelled']) {
                const browserHint = await request(route + '/status?status=' + status, { headers });
                assert.equal(browserHint.gatewayStatus, 'awaiting_payment');
                assert.equal(browserHint.paymentStatus, 'pending');
                assert.equal(browserHint.continuation.reason, 'EARLIER_ATTEMPT_UNRESOLVED');
            }
            await request(route + '/status', { status: kind === 'guest' ? 404 : 401 });

            // Simulate a long gap after dispatch without a browser event,
            // background worker or payment-expiry update.
            await models.sequelize.query(
                'UPDATE gateway_payment_attempts SET created_at=DATE_SUB(NOW(), INTERVAL 8 DAY) WHERE id=?',
                { replacements: [attempt.id] }
            );
            const inactive = await request(route + '/status', { headers });
            assert.equal(inactive.gatewayStatus, 'awaiting_payment');
            assert.equal(inactive.checkoutActivity, 'inactive');
            assert.deepEqual(await request(route + '/status', { headers }), inactive);
            const inactiveAdmin = (await request('/orders/' + id, { headers: admin })).data;
            assert.equal(inactiveAdmin.cardPaymentOutcome.checkoutActivity, 'inactive');
            assert.equal((await payment.reload()).payment_status, 'pending');
            assert.equal((await invoice.reload()).status, 'draft');
            assert.equal(Number((await stock.reload()).quantity_on_hand), before);
            assert.equal(Number(stock.quantity_reserved), 1);
            assert.equal(await models.InventoryStockMovement.count(), movementCount);
            assert.equal((await sales()).rows.some(row => row.orderId === String(id)), false);
            assert.equal(await deliverNextPaidInvoice({ models, transport: assert.fail }), 'idle');
            await request(route + '/session', { headers, body: {}, status: 409 });
            const decline = scenario.notification(attempt, 'failure');
            await callback(decline);
            assert.deepEqual(await settlement.settle(await digest(decline)), { status: 'provider_attempt_failed' });
            assert.equal((await request(route + '/status', { headers })).gatewayStatus, 'provider_attempt_failed');
            if (recoveryHeaders) {
                const recoveryRoute = '/gateway/recovery/orders/' + id + '/status';
                const recovered = await request(recoveryRoute, { headers: recoveryHeaders });
                assert.equal(recovered.gatewayStatus, 'provider_attempt_failed');
                assert.equal(recovered.checkoutActivity, 'inactive');
            }
            const good = scenario.notification(attempt, 'delayed');
            await callback(good);
            assert.equal((await request(route + '/status', { headers })).gatewayStatus, 'pending_verification');
            assert.equal((await payment.reload()).payment_status, 'pending');
            await callback(scenario.notification(attempt, 'invalid-signature'), 503);
            const unmatched = scenario.notification(attempt, 'reference-mismatch');
            await callback(unmatched);
            assert.equal((await settlement.settle(await digest(unmatched))).reason, 'UNKNOWN_INVOICE');
            const results = await Promise.all([callback(good), callback(good)]);
            assert.deepEqual(results, [{ Status: 200 }, { Status: 200 }]);
            const key = await digest(good);
            const settled = await Promise.all([settlement.settle(key), settlement.settle(key)]);
            assert.equal(settled.filter(result => result.status === 'settled' && !result.alreadySettled).length, 1);
            for (const laterOutcome of ['failure', 'pending']) {
                const later = scenario.notification(attempt, laterOutcome);
                assert.deepEqual(await callback(later), { Status: 200 });
                assert.equal((await settlement.settle(await digest(later))).reason, 'UNMAPPED_PROVIDER_STATUS');
            }
            assert.equal((await order.reload()).payment_status, 'paid');
            assert.equal((await fulfillment(id)).allowed, true);
            assert.equal((await payment.reload()).payment_status, 'paid');
            assert.equal((await invoice.reload()).status, 'paid');
            assert.equal(Number(invoice.balance_amount), 0);
            assert.equal(await models.Invoice.count({ where: { order_id: id } }), 1);
            assert.equal(Number((await stock.reload()).quantity_on_hand), before - 1);
            assert.equal(Number(stock.quantity_reserved), 0);
            assert.equal(await catalogAvailability(), before - 1);
            assert.equal(await models.InventoryStockMovement.count(), movementCount + 1);
            const [[reservation]] = await models.sequelize.query(
                'SELECT status FROM order_stock_reservations WHERE order_id=?', { replacements: [id] });
            assert.equal(reservation.status, 'consumed');
            const salesRows = (await sales()).rows.filter(row => row.orderId === String(id));
            assert.equal(salesRows.length, 1);
            assert.equal(salesRows[0].totalSales, 100);
            const verified = await request(route + '/status', { headers });
            assert.equal(verified.paymentStatus, 'paid');
            assert.equal(verified.gatewayStatus, 'confirmed');
            assert.equal(verified.continuation.reason, 'PAYMENT_COMPLETED');
            assert.equal(verified.checkoutActivity, undefined);
            assert.deepEqual(verified.receipt, {
                orderReference: order.order_number, amount: '130.00', currency: 'LKR',
                canViewOrder: kind === 'registered'
            });
            const afterAdmin = (await request('/orders/' + id, { headers: admin })).data;
            assert.equal(afterAdmin.payment_status, 'paid');
            assert.equal(afterAdmin.cardPaymentNotification.status, 'pending');
            assert.equal(afterAdmin.cardPaymentNotification.attempts, 0);
            assert.deepEqual(afterAdmin.cardPaymentOutcome, {
                gatewayStatus: 'confirmed', reconciliationRequired: false
            });
            assert.equal(String(afterAdmin.invoices[0].id), String(invoice.id));
            const paidCard = (await request('/payments?method=card&status=paid', { headers: admin })).data;
            const cardRows = paidCard.filter(row => String(row.order_id) === String(id));
            assert.deepEqual(cardRows.map(row => Number(row.amount)), [130]);
            const presentedInvoice = (await request('/invoices/' + invoice.id, { headers: admin })).data;
            assert.equal(presentedInvoice.document_status, 'final');
            assert.equal(presentedInvoice.totals.total, 130);
            assert.equal(presentedInvoice.payment.amount_paid, 130);
            assert.equal(presentedInvoice.payment.outstanding_balance, 0);
            if (kind === 'guest') {
                assert.equal((await request('/gateway/recovery/orders/' + id + '/status', { headers: recoveryHeaders })).paymentStatus, 'paid');
            } else {
                const list = (await request('/customer-orders', { headers })).data;
                assert.equal(list.find(row => String(row.id) === String(id)).payment_status, 'paid');
                const details = (await request('/customer-orders/' + id, { headers })).data;
                assert.equal(details.payment_status, 'paid');
                assert.equal(details.cardPaymentStatus, 'confirmed');
                assert.equal(details.cardInvoice.status, 'paid');
                assert.equal(Number(details.cardInvoice.balance_amount), 0);
            }

            const captured = [];
            const transport = async payload => {
                assert.equal(String(payload.paymentId), String(payment.id));
                const settledInvoice = await models.Invoice.findByPk(payload.invoiceId);
                assert.equal(String(settledInvoice.id), String(invoice.id));
                assert.equal(settledInvoice.status, 'paid');
                assert.equal(payload.to, kind === 'guest' ? 'guest@example.invalid' : email);
                assert.match(payload.subject, new RegExp(order.order_number));
                assert.match(payload.text, /LKR 130\.00/);
                assert.equal(payload.attachments[0].documentStatus, 'final');
                assert.equal(payload.attachments[0].invoiceNumber, invoice.invoice_number);
                const pdf = payload.attachments[0].content.toString('latin1');
                assert.match(pdf, /^%PDF-/);
                assert.ok(pdf.includes(invoice.invoice_number));
                for (const text of ['Card', 'Amount Paid: Rs. 130.00', 'Outstanding: Rs. 0.00',
                    'Delivery Charge: Rs. 30.00', 'Discount: - Rs. 10.00', 'Tax: Rs. 0.00']) {
                    assert.ok(pdf.includes(text), text);
                }
                captured.push(payload.idempotencyKey);
                return { accepted: true, reference: 'fixture-4321' };
            };
            assert.equal(await deliverNextPaidInvoice({ models, transport: async payload => {
                assert.equal(payload.idempotencyKey, 'gateway-payment-confirmed:' + payment.id);
                throw new DeliveryFailure('not_accepted');
            } }), 'retry');
            assert.equal((await payment.reload()).payment_status, 'paid');
            await models.sequelize.query('UPDATE gateway_payment_outbox SET available_at=NOW() WHERE payment_id=?',
                { replacements: [payment.id] });
            assert.equal(await deliverNextPaidInvoice({ models, transport }), 'sent');
            assert.equal(await deliverNextPaidInvoice({ models, transport }), 'idle');
            assert.deepEqual(captured, ['gateway-payment-confirmed:' + payment.id]);
            const observed = (await request('/orders/' + id, { headers: admin })).data.cardPaymentNotification;
            assert.deepEqual({
                event: observed.event, status: observed.status, attempts: observed.attempts,
                recipient: observed.recipientMasked, reference: observed.acceptanceReferenceSuffix
            }, {
                event: 'card_payment_confirmed', status: 'sent', attempts: 2,
                recipient: (kind === 'guest' ? 'g' : 'r') + '***@***', reference: '…4321'
            });
            assert.ok(observed.lastAttemptAt);
            assert.ok(observed.acceptedAt);
            assert.doesNotMatch(JSON.stringify(observed), /example\.invalid|fixture-4321/);
        });
    }

    await t.test('unresolved amount and reference conflicts block an undelivered paid invoice', async () => {
        const { id, headers, route } = await prepare('registered');
        const { attemptId } = await request(route + '/session', { headers, body: {} });
        const attempt = await models.GatewayPaymentAttempt.findByPk(attemptId);
        const wrong = scenario.notification(attempt, 'amount-mismatch');
        assert.deepEqual(await callback(wrong), { Status: 200 });
        assert.equal((await settlement.settle(await digest(wrong))).reason, 'AMOUNT_MISMATCH');
        assert.equal(await deliverNextPaidInvoice({ models, transport: assert.fail }), 'idle');

        const good = scenario.notification(attempt);
        assert.deepEqual(await callback(good), { Status: 200 });
        assert.equal((await settlement.settle(await digest(good))).status, 'settled');
        const conflicting = scenario.notification(attempt, 'conflict');
        await callback(conflicting);
        assert.equal((await settlement.settle(await digest(conflicting))).reason, 'REFERENCE_CONFLICT');

        let sends = 0;
        assert.equal(await deliverNextPaidInvoice({ models, transport: async () => { sends++; } }), 'failed');
        assert.equal(await deliverNextPaidInvoice({ models, transport: assert.fail }), 'idle');
        assert.equal(sends, 0);

        const observed = (await request('/orders/' + id, { headers: admin })).data;
        assert.equal(observed.payment_status, 'paid');
        assert.deepEqual(observed.cardPaymentOutcome, { gatewayStatus: 'confirmed', reconciliationRequired: true });
        assert.equal(observed.cardPaymentNotification.status, 'failed');
        assert.equal(observed.cardPaymentNotification.failureCategory, 'reconciliation_required');
    });

    await t.test('pending, unknown and timeout retain stock and prohibit redispatch', async () => {
        const before = Number((await stock.reload()).quantity_on_hand);
        for (const outcome of ['pending', 'unknown', 'timeout']) {
            const { id, headers, route } = await prepare('guest');
            const dispatches = scenario.dispatches;
            scenario.setOutcome(outcome);
            await request(route + '/session', { headers, body: {}, status: outcome === 'pending' ? 200 : 409 });
            const attempt = await models.GatewayPaymentAttempt.findOne({ where: { order_id: id } });
            if (outcome === 'timeout') assert.equal(attempt.error_code, 'TIMEOUT');
            if (outcome === 'pending') {
                const failure = scenario.notification(attempt, 'failure');
                assert.deepEqual(await callback(failure), { Status: 200 });
                assert.deepEqual(await settlement.settle(await digest(failure)), { status: 'provider_attempt_failed' });
                const customerStatus = await request(route + '/status?status=cancelled', { headers });
                assert.equal(customerStatus.gatewayStatus, 'provider_attempt_failed');
                assert.equal(customerStatus.paymentStatus, 'pending');
                const operatorStatus = (await request('/orders/' + id, { headers: admin })).data;
                assert.equal(operatorStatus.cardPaymentOutcome.gatewayStatus, 'provider_attempt_failed');
                assert.equal(operatorStatus.invoices[0].status, 'draft');
                assert.equal((await fulfillment(id)).allowed, false);
                assert.equal((await sales()).rows.some(row => row.orderId === String(id)), false);
                const frame = scenario.notification(attempt, 'pending');
                await callback(frame);
                assert.equal((await settlement.settle(await digest(frame))).reason, 'UNMAPPED_PROVIDER_STATUS');
            }
            await request(route + '/session', { headers, body: {}, status: 409 });
            assert.equal(scenario.dispatches, dispatches + 1);
            assert.equal((await models.Order.findByPk(id)).payment_status, 'unpaid');
        }
        scenario.setOutcome('pending');
        assert.equal(Number((await stock.reload()).quantity_on_hand), before);
        assert.equal(Number(stock.quantity_reserved), 3);
        assert.equal(await deliverNextPaidInvoice({ models, transport: assert.fail }), 'idle');
    });

    await t.test('registered and guest COD still quote, deduct stock and remain eligible for approval', async () => {
        const before = Number((await stock.reload()).quantity_on_hand);
        const reserved = Number(stock.quantity_reserved);
        for (const kind of ['registered', 'guest']) {
            const { id } = await prepareWithEmailCheck(kind, 'cash');
            const payment = await models.Payment.findOne({ where: { order_id: id } });
            const invoice = await models.Invoice.findOne({ where: { order_id: id } });
            assert.equal(payment.payment_method, 'cash');
            assert.equal(payment.payment_status, 'unpaid');
            assert.equal(invoice.status, 'draft');
            assert.equal(Number(invoice.balance_amount), 130);
            assert.equal(await models.GatewayPaymentAttempt.count({ where: { order_id: id } }), 0);
            assert.equal((await fulfillment(id)).allowed, true);
        }
        assert.equal(Number((await stock.reload()).quantity_on_hand), before - 2);
        assert.equal(Number(stock.quantity_reserved), reserved);
    });

    await t.test('fixture-signed status 1 cannot settle either genuine transport provenance', async () => {
        const { id, headers, route } = await prepare('registered');
        const { attemptId } = await request(route + '/session', { headers, body: {} });
        const attempt = await models.GatewayPaymentAttempt.findByPk(attemptId);
        const frame = scenario.notification(attempt);
        // Deliberately change the provenance of this disposable record only, to
        // prove even correctly signed fixture evidence cannot cross that boundary.
        await attempt.update({ provenance: 'payable_sdk_sandbox' });
        const before = await stock.reload();
        const physical = before.quantity_on_hand;
        const reserved = before.quantity_reserved;
        await callback(frame);
        const key = await digest(frame);
        assert.equal((await settlement.settle(key)).reason, 'UNMAPPED_PROVIDER_STATUS');
        await attempt.update({ provenance: 'payable_direct_sandbox' });
        const direct = await request('/gateway-admin/operations/attempts?provenance=payable_direct_sandbox',
            { headers: admin });
        assert.deepEqual(direct.rows.map(row => row.provenance), ['payable_direct_sandbox']);
        assert.equal((await settlement.settle(key)).reason, 'UNMAPPED_PROVIDER_STATUS');
        await attempt.update({ provenance: 'payable_sdk_sandbox' });
        assert.equal((await models.Order.findByPk(id)).payment_status, 'unpaid');
        await stock.reload();
        assert.equal(stock.quantity_on_hand, physical);
        assert.equal(stock.quantity_reserved, reserved);
        assert.equal(await deliverNextPaidInvoice({ models, transport: assert.fail }), 'idle');
    });

    await t.test('operations distinguish fixture-confirmed terminal failure and cancellation', async () => {
        const { finalityVerifier } = require('./fixtures/gatewayCheckoutScenario');
        const physical = (await stock.reload()).quantity_on_hand;
        for (const [outcome, code] of [
            ['failure', 'VERIFIED_TERMINAL_FAILURE'], ['cancelled', 'VERIFIED_TERMINAL_CANCELLATION']
        ]) {
            const { headers, route } = await prepare('registered');
            const session = await request(route + '/session', { headers, body: {} });
            const attempt = await models.GatewayPaymentAttempt.findByPk(session.attemptId);
            const frame = scenario.notification(attempt, 'failure');
            // Select SDK-shaped fixture provenance inside the disposable database only.
            await attempt.update({ provenance: 'payable_sdk_sandbox' });
            await callback(frame);
            const key = await digest(frame);
            const terminalSettlement = createGatewaySettlement({
                models, env: { ...env, PAYABLE_TEST_ACTUAL_SETTLEMENT: 'true' },
                verifyTerminalFailure: finalityVerifier(outcome, key)
            });
            assert.equal((await terminalSettlement.recoverTerminalFailure(key, operator.id)).status, 'released');
            const details = await request('/gateway-admin/operations/payment/' + attempt.payment_id, { headers: admin });
            assert.equal(details.terminalOutcome, code);
            assert.equal(details.reservationState, 'released');
            assert.equal(details.recoveries.length, 1);
            assert.equal(details.notificationStatus, null);
        }
        assert.equal((await stock.reload()).quantity_on_hand, physical);
    });

    await t.test('admin operations reconcile attempts, money, notifications and audit without financial writes', async () => {
        const ops = '/gateway-admin/operations/';
        await request(ops + 'overview', { status: 401 });
        await request(ops + 'overview', { headers: registered, status: 401 });
        for (const filter of ['limit=99', 'sort=bad', 'from=2026-02-31', 'page=1&page=2']) {
            await request(ops + 'transactions?' + filter, { headers: admin, status: 400 });
        }
        const empty = await request(ops + 'overview?from=2001-01-01&to=2001-01-02', { headers: admin });
        assert.equal(Number(empty.attempts), 0);
        assert.equal(Number(empty.settledValue), 0);
        const overview = await request(ops + 'overview', { headers: admin });
        assert.equal(Number(overview.settledPayments), 0);
        assert.equal(Number(overview.settledValue), 0);
        assert.equal(Number(overview.syntheticSettledPayments), 3);
        assert.equal(Number(overview.syntheticSettledValue), 390);
        assert.ok(Number(overview.attempts) > Number(overview.settledPayments));
        assert.ok(Number(overview.unresolvedPayments) > 0);
        assert.equal(Number(overview.verifiedFailures), 1);
        assert.equal(Number(overview.verifiedCancellations), 1);
        assert.equal(overview.authoritativeInquiryAvailable, false);
        assert.equal(overview.returnOrigin, 'https://fixture.invalid');
        assert.doesNotMatch(JSON.stringify(overview), /not-public|merchant-token/i);

        const first = await request(ops + 'transactions?limit=1&sort=newest', { headers: admin });
        const second = await request(ops + 'transactions?limit=1&page=2', { headers: admin });
        assert.equal(first.hasMore, true);
        assert.notEqual(first.rows[0].paymentId, second.rows[0].paymentId);
        const oldest = await request(ops + 'transactions?limit=1&sort=oldest', { headers: admin });
        assert.notEqual(oldest.rows[0].paymentId, first.rows[0].paymentId);
        const guestRows = await request(ops + 'transactions?customer=guest', { headers: admin });
        assert.ok(guestRows.rows.length);
        assert.ok(guestRows.rows.every(row => row.customer === 'guest'));
        const registeredRows = await request(ops + 'transactions?customer=registered', { headers: admin });
        assert.ok(registeredRows.rows.length);
        assert.ok(registeredRows.rows.every(row => row.customer === 'registered'));
        const matching = await request(ops + 'transactions?reference=' + encodeURIComponent(oldest.rows[0].orderReference), { headers: admin });
        assert.equal(matching.rows[0].orderReference, oldest.rows[0].orderReference);
        const attempts = await request(ops + 'attempts?provenance=payable_sdk_sandbox', { headers: admin });
        assert.equal(attempts.rows.length, 3);
        assert.equal(attempts.rows[0].provenance, 'payable_sdk_sandbox');
        const unresolved = await request(ops + 'unresolved', { headers: admin });
        assert.ok(unresolved.rows.some(row => Number(row.signedDecline)));
        assert.ok(unresolved.rows.some(row => row.dispatcherCode === 'TIMEOUT'));
        assert.ok(unresolved.rows.every(row => row.reservationState === 'reserved'));

        const notifications = await request(ops + 'notifications?notification=sent', { headers: admin });
        assert.equal(notifications.rows.length, 2);
        assert.ok(notifications.rows.every(row => ['g***@***', 'r***@***'].includes(row.maskedRecipient)));
        const paymentId = notifications.rows[0].paymentId;
        const detail = await request(ops + 'payment/' + paymentId, { headers: admin });
        assert.equal(detail.invoices.length, 1);
        assert.ok(detail.evidence.length);
        assert.ok(detail.attempts.length);
        assert.doesNotMatch(JSON.stringify(detail), /example\.invalid|signed_check_value|signed_merchant_key|bearer/i);
        await request(ops + 'payment/999999999', { headers: admin, status: 404 });
        const queue = await request(ops + 'reconciliation', { headers: admin });
        assert.ok(queue.rows.some(row => row.reason === 'AMOUNT_MISMATCH'));
        const conflict = queue.rows.find(row => row.reason === 'REFERENCE_CONFLICT');
        assert.ok(conflict.paymentId);
        const path = ops + 'reconciliation/' + conflict.id + '/review';
        const body = { action: 'review_complete', reason: 'provider_clarification_needed' };
        await request(path, { headers: admin, body, status: 403 });
        await request(path, {
            headers: admin,
            body: {
                action: 'case_claimed',
                reason: 'evidence_reviewed'
            },
            status: 403
        });

        const writePermission = await models.Permission.create({ name: 'payments.update', module: 'payments' });
        await role.addPermission(writePermission);
        const refreshed = await request('/auth/login', { body: { email: operator.email, password } });
        const reviewer = { Authorization: 'Bearer ' + refreshed.data.token };
        await request(path, { headers: reviewer, body: { ...body, note: '<script>' }, status: 400 });
        const before = await models.Payment.findByPk(conflict.paymentId);
        const stockBefore = (await stock.reload()).quantity_reserved;
        assert.equal((await request(path, { headers: reviewer, body })).reviewStatus, 'review_complete');
        assert.equal((await request(ops + 'reconciliation', { headers: admin })).rows
            .find(row => row.id === conflict.id).reviewStatus, 'review_complete');
        await require('../services/gatewayOperationsService').createGatewayOperations({ models, env })
            .list('audit', { limit: '50' });
        const logs = await request(ops + 'audit?limit=50', { headers: admin });
        const decision = logs.rows.find(row => row.action === 'review_complete');
        assert.equal(decision.reason, body.reason);
        assert.equal(decision.operatorId, String(operator.id));
        for (const recorded of ['payment_settled', 'reconciliation_detected', 'recovery_recorded', 'verified_evidence_recorded']) {
            assert.ok(logs.rows.some(row => row.action === recorded), recorded);
        }
        const after = await models.Payment.findByPk(conflict.paymentId);
        assert.equal(after.payment_status, before.payment_status);
        assert.equal((await stock.reload()).quantity_reserved, stockBefore);
        const afterReview = await request(ops + 'payment/' + conflict.paymentId, { headers: admin });
        assert.equal(Number(afterReview.reconciliationRequired), 1);
        assert.equal(afterReview.reviews[0].action, 'review_complete');

        // PG9.6.9: operational ownership and investigation.
        const claimBody = {
            action: 'case_claimed',
            reason: 'evidence_reviewed'
        };

        const claim = await request(path, {
            headers: reviewer,
            body: claimBody
        });

        assert.equal(
            claim.assignedOperatorId,
            String(operator.id)
        );

        const duplicateClaim = await request(path, {
            headers: reviewer,
            body: claimBody
        });

        assert.equal(
            duplicateClaim.assignedOperatorId,
            String(operator.id)
        );

        const assignedQueue = await request(
            ops + 'reconciliation',
            { headers: reviewer }
        );

        const assignedCase = assignedQueue.rows.find(
            row => row.id === conflict.id
        );

        assert.equal(
            assignedCase.assignedOperatorId,
            String(operator.id)
        );

        assert.equal(
            assignedCase.reviewStatus,
            'review_complete'
        );

        await request(path, {
            headers: reviewer,
            body: {
                action: 'investigation_note',
                reason: 'provider_clarification_needed'
            }
        });

        await request(path, {
            headers: reviewer,
            body: {
                action: 'case_released',
                reason: 'observation_recorded'
            }
        });

        const releasedQueue = await request(
            ops + 'reconciliation',
            { headers: reviewer }
        );

        const releasedCase = releasedQueue.rows.find(
            row => row.id === conflict.id
        );

        assert.equal(releasedCase.assignedOperatorId, null);
        assert.equal(releasedCase.reviewStatus, 'review_complete');

        const ownershipAudit = await request(
            ops + 'audit?limit=50',
            { headers: reviewer }
        );

        for (const action of [
            'case_claimed',
            'investigation_note',
            'case_released'
        ]) {
            assert.ok(
                ownershipAudit.rows.some(
                    row => row.action === action
                ),
                action
            );
        }

        assert.equal(
            (await models.Payment.findByPk(conflict.paymentId))
                .payment_status,
            before.payment_status
        );

        assert.equal(
            (await stock.reload()).quantity_reserved,
            stockBefore
        );


    });


    let guestFixture = 20;
    async function retryFixture(kind, terminal = 'failed', promoCode) {
        const checkout = await prepare(kind, 'card', '192.0.2.' + guestFixture++, promoCode);
        const route = checkout.route.replace('/gateway/', '/gateway-retry/');
        const session = await request(route + '/session', { headers: checkout.headers, body: {} });
        const prior = await models.GatewayPaymentAttempt.findByPk(session.attemptId);
        const decline = scenario.notification(prior, 'failure');
        await callback(decline);
        const key = await digest(decline);
        const outcome = { failed: 'irreversible_failure', cancelled: 'irreversible_cancellation', expired: 'irreversible_expiry' }[terminal];
        const recovery = createGatewaySettlement({
            models, env, simulateDirectApi: true,
            verifyTerminalFailure: async id => id === key ? { digest: id, outcome, reference: 'isolated-' + id.slice(0, 12) } : null
        });
        return { ...checkout, route, prior, key,
            release: () => recovery.recoverTerminalFailure(key, operator.id),
            approve: () => replacementApprovals.set(key, String(prior.id) + ':' + terminal),
            post: body => request(route + '/session', { headers: checkout.headers, body, status: [200, 409] }),
            read: () => request(route + '/status', { headers: checkout.headers })
        };
    }

    async function reservations(id) {
        const [rows] = await models.sequelize.query(
            'SELECT id, status FROM order_stock_reservations WHERE order_id=? ORDER BY id', { replacements: [id] });
        return rows;
    }

    await t.test('registered replacement reholds stock and settles once, with old success journaled', async () => {
        const f = await retryFixture('registered');
        assert.equal((await f.read()).continuation.action, 'none');
        assert.equal((await f.post({ replacementAttemptId: String(f.prior.id) })).code, 'PAYMENT_REVIEW_REQUIRED');
        await models.sequelize.query('UPDATE gateway_payment_attempts SET created_at=NOW()-INTERVAL 2 HOUR WHERE id=?',
            { replacements: [f.prior.id] });
        assert.equal((await f.read()).checkoutActivity, 'inactive');
        assert.equal((await f.read()).continuation.action, 'none');
        assert.equal((await f.release()).status, 'released');
        const released = await reservations(f.id);
        assert.equal(released[0].status, 'released');
        assert.equal((await f.read()).continuation.reason, 'TERMINAL_RETRY_UNAVAILABLE');
        f.approve();

        const body = { replacementAttemptId: String(f.prior.id) };
        assert.equal((await f.read()).continuation.action, 'dispatch_replacement');
        await request(f.route + '/session', { body, status: 401 });
        const other = await models.Customer.create({ customer_code: 'RETRY-OTHER', first_name: 'Other',
            last_name: 'Fixture', email: 'retry-other@example.invalid', password_hash: await bcrypt.hash(password, 4),
            email_verified_at: new Date() });
        const otherLogin = await request('/customer-auth/login', { body: { identifier: other.email, password } });
        await request(f.route + '/session', { headers: { Authorization: 'Bearer ' + otherLogin.token }, body, status: 404 });
        await request(f.route + '/session', { headers: { ...f.headers, 'X-Customer-Id': '999' },
            body: { replacementAttemptId: '999' }, status: 409 });
        await request(f.route.replace('/gateway-retry/', '/gateway/') + '/session', {
            headers: f.headers, body, status: 409
        });
        assert.equal((await f.post({})).code, 'TERMINAL_RETRY_UNAVAILABLE');

        const physical = Number((await stock.reload()).quantity_on_hand);
        const oldReserved = Number(stock.quantity_reserved);
        const beforeDispatch = scenario.dispatches;
        const replies = await Promise.all([f.post(body), f.post(body)]);
        const next = replies.find(reply => reply.attemptId);
        assert.ok(next, JSON.stringify(replies));
        assert.equal(replies.filter(reply => reply.attemptId).length, 1);
        assert.equal(scenario.dispatches, beforeDispatch + 1);
        assert.notEqual(next.attemptId, String(f.prior.id));
        assert.equal((await f.read()).continuation.action, 'none');
        const reheld = await reservations(f.id);
        assert.equal(String(reheld[0].id), String(released[0].id));
        assert.equal(reheld[0].status, 'reserved');
        assert.equal(Number((await stock.reload()).quantity_reserved), oldReserved + 1);

        const attempt = await models.GatewayPaymentAttempt.findByPk(next.attemptId);
        assert.notEqual(attempt.merchant_invoice_ref, f.prior.merchant_invoice_ref);
        const financialReport = () => require('../services/gatewayFinancialReportService').getVerifiedCollections({
            sequelize: models.sequelize, scope: 'synthetic', range: {
                start: date + ' 00:00:00', endExclusive: '2099-01-01 00:00:00'
            }
        });
        const beforeFinancial = await financialReport();
        const good = scenario.notification(attempt);
        await Promise.all([callback(good), callback(good)]);
        const key = await digest(good);
        const outcomes = await Promise.all([settlement.settle(key), settlement.settle(key)]);
        assert.equal(outcomes.filter(result => result.status === 'settled' && !result.alreadySettled).length, 1);
        assert.equal(outcomes.filter(result => result.alreadySettled).length, 1);
        assert.equal((await f.read()).gatewayStatus, 'confirmed');
        assert.equal((await reservations(f.id))[0].status, 'consumed');
        assert.equal(Number((await stock.reload()).quantity_on_hand), physical - 1);
        assert.equal(Number(stock.quantity_reserved), oldReserved);
        assert.equal(await models.InventoryStockMovement.count({
            where: { reference_type: 'order', reference_id: f.id, movement_type: 'sale' }
        }), 1);
        const invoices = await models.Invoice.findAll({ where: { order_id: f.id } });
        assert.equal(invoices.length, 1);
        assert.equal(invoices[0].status, 'paid');
        const [outbox] = await models.sequelize.query('SELECT payment_id FROM gateway_payment_outbox WHERE payment_id=?',
            { replacements: [attempt.payment_id] });
        assert.equal(outbox.length, 1);
        assert.equal((await sales()).rows.filter(row => row.orderId === String(f.id)).length, 1);
        const financial = await financialReport();
        assert.equal(financial.grossCollectedAmount, beforeFinancial.grossCollectedAmount);
        assert.equal(financial.reconciliationCount, beforeFinancial.reconciliationCount + 1);
        const refund = require('../services/gatewayRefundService').createGatewayRefund({
            models, env: { ...env, PAYABLE_REFUND_WEBHOOK_URL: env.PAYABLE_ORIGIN_DOMAIN + '/refund-webhook' }
        });
        await assert.rejects(refund.reserve({ attemptId: attempt.id, refundRef: randomUUID(), amount: '1.00' }),
            /Refund requires attempt reconciliation/);
        const refundContext = await request('/gateway-admin/refund-workflow/payments/' + attempt.payment_id, { headers: admin });
        assert.equal(refundContext.reason, 'AMBIGUOUS_PAYMENT_HISTORY');
        const late = scenario.notification(f.prior);
        await callback(late);
        assert.equal((await settlement.settle(await digest(late))).status, 'needs_reconciliation');
        assert.equal((await models.Payment.findByPk(attempt.payment_id)).transaction_reference, good.payableTransactionId);
        assert.equal(Number((await stock.reload()).quantity_on_hand), physical - 1);
        const paid = await f.read();
        assert.equal(paid.gatewayStatus, 'confirmed');
        assert.equal(paid.reconciliationRequired, true);
        assert.equal(paid.continuation.action, 'none');
    });

    await t.test('guest replacement requires original checkout authorization and fails closed on changed terms', async () => {
        const f = await retryFixture('guest', 'cancelled');
        assert.equal((await f.release()).status, 'released');
        f.approve();
        const recovery = await request(f.route + '/recovery', { headers: f.headers, body: {} });
        const recoveryRoute = '/gateway-retry/recovery/orders/' + f.id;
        const scoped = { 'X-Gateway-Recovery-Token': recovery.recoveryToken };
        assert.equal((await request(recoveryRoute + '/status', { headers: scoped })).continuation.reason, 'RECOVERY_READ_ONLY');
        const body = { replacementAttemptId: String(f.prior.id) };
        await request(f.route + '/session', { headers: scoped, body, status: 404 });
        const price = await models.ItemPaymentPrice.findOne({ where: { variant_id: variant.id, payment_method: 'card' } });
        const promotion = await models.DiscountCampaign.findOne({ where: { campaign_name: 'Fixture discount' } });
        const delivery = await models.PrepaidDeliverySetting.findByPk(1);
        for (const [candidate, field, value] of [
            [price, 'price', 111], [promotion, 'discount_value', 9], [delivery, 'colombo_first_kg_charge', 31]
        ]) {
            const current = candidate[field];
            await candidate.update({ [field]: value });
            assert.equal((await f.read()).continuation.reason, 'REQUOTE_REQUIRED');
            assert.equal((await f.post(body)).code, 'REQUOTE_REQUIRED');
            assert.equal((await reservations(f.id))[0].status, 'released');
            await candidate.update({ [field]: current });
        }
        const physical = (await stock.reload()).quantity_on_hand;
        await stock.update({ quantity_on_hand: stock.quantity_reserved });
        assert.equal((await f.read()).continuation.reason, 'RESERVED_STOCK_UNAVAILABLE');
        assert.equal((await f.post(body)).code, 'RESERVED_STOCK_UNAVAILABLE');
        await stock.update({ quantity_on_hand: physical });

        const create = models.GatewayPaymentAttempt.create;
        const beforeRollback = Number((await stock.reload()).quantity_reserved);
        models.GatewayPaymentAttempt.create = async () => { throw new Error('synthetic attempt insertion failure'); };
        try {
            assert.equal((await f.post(body)).code, 'PAYMENT_REVIEW_REQUIRED');
        } finally {
            models.GatewayPaymentAttempt.create = create;
        }
        assert.equal((await reservations(f.id))[0].status, 'released');
        assert.equal((await models.Payment.findByPk(f.prior.payment_id)).payment_status, 'cancelled');
        assert.equal(Number((await stock.reload()).quantity_reserved), beforeRollback);
        // Keep a valid existing reservation in the fixture and ensure dispatch does not reserve twice.
        const { prepareReservations, reacquireReservations } = require('../services/gatewayStockReservationService');
        await models.sequelize.transaction(async transaction => {
            const order = await models.Order.findByPk(f.id, { transaction, lock: transaction.LOCK.UPDATE });
            const prepared = await prepareReservations({ models, order, transaction, allowReleased: true });
            assert.ok(Array.isArray(prepared));
            await reacquireReservations({ models, prepared, transaction });
        });
        const session = await f.post(body);
        assert.ok(session.attemptId, JSON.stringify(session));
        assert.equal(session.retainGuestCheckoutContext, true);
        assert.equal(Number((await stock.reload()).quantity_reserved), beforeRollback + 1);

        // Older charge evidence received before replacement settlement blocks that settlement.
        const oldSuccess = scenario.notification(f.prior);
        await callback(oldSuccess);
        assert.equal((await settlement.settle(await digest(oldSuccess))).reason, 'LATE_PAYMENT_SUCCESS');
        const next = await models.GatewayPaymentAttempt.findByPk(session.attemptId);
        const currentSuccess = scenario.notification(next);
        await callback(currentSuccess);
        assert.equal((await settlement.settle(await digest(currentSuccess))).status, 'needs_reconciliation');
        assert.equal((await f.read()).gatewayStatus, 'needs_reconciliation');
        assert.equal((await reservations(f.id))[0].status, 'reserved');
    });

    await t.test('two eligible customers compete for the last free unit without overselling', async () => {
        const first = await retryFixture('registered', 'expired');
        const second = await retryFixture('guest');
        for (const f of [first, second]) {
            assert.equal((await f.release()).status, 'released');
            f.approve();
            const decision = (await f.read()).continuation;
            assert.equal(decision.action, 'dispatch_replacement', JSON.stringify(decision));
        }
        const physical = (await stock.reload()).quantity_on_hand;
        const reserved = Number(stock.quantity_reserved);
        await stock.update({ quantity_on_hand: reserved + 1 });
        const customers = [first, second];
        let outcomes;
        try {
            outcomes = await Promise.all(customers.map(f => f.post({ replacementAttemptId: String(f.prior.id) })));
            assert.equal(outcomes.filter(result => result.attemptId).length, 1);
            assert.equal(outcomes.filter(result => result.code === 'RESERVED_STOCK_UNAVAILABLE').length, 1, JSON.stringify(outcomes));
            assert.equal(Number((await stock.reload()).quantity_reserved), reserved + 1);
        } finally {
            await stock.update({ quantity_on_hand: physical });
        }
        const winner = customers[outcomes.findIndex(result => result.attemptId)];
        const latest = await models.GatewayPaymentAttempt.findByPk(outcomes.find(result => result.attemptId).attemptId);
        const decline = scenario.notification(latest, 'failure');
        await callback(decline);
        const key = await digest(decline);
        const recovery = createGatewaySettlement({ models, env, simulateDirectApi: true,
            verifyTerminalFailure: async id => id === key
                ? { digest: id, outcome: 'irreversible_failure', reference: 'isolated-next-' + id.slice(0, 12) } : null });
        assert.equal((await recovery.recoverTerminalFailure(key, operator.id)).status, 'released');
        replacementApprovals.set(key, String(latest.id) + ':failed');
        assert.equal((await winner.read()).continuation.attemptId, String(latest.id));
        assert.equal((await winner.post({ replacementAttemptId: String(winner.prior.id) })).code, 'TERMINAL_RETRY_UNAVAILABLE');
        const third = await winner.post({ replacementAttemptId: String(latest.id) });
        assert.ok(third.attemptId);
        assert.notEqual(third.attemptId, String(latest.id));
    });

    await t.test('stored old success blocks replacement before dispatch or inventory reacquisition', async () => {
        const f = await retryFixture('registered');
        assert.equal((await f.release()).status, 'released');
        f.approve();
        assert.equal((await f.read()).continuation.action, 'dispatch_replacement');
        const old = scenario.notification(f.prior);
        await callback(old);
        const before = scenario.dispatches;
        assert.equal((await f.read()).continuation.reason, 'PAYMENT_REVIEW_REQUIRED');
        assert.equal((await f.post({ replacementAttemptId: String(f.prior.id) })).code, 'PAYMENT_REVIEW_REQUIRED');
        assert.equal((await reservations(f.id))[0].status, 'released');
        assert.equal(scenario.dispatches, before);
    });

    await t.test('replacement honours only the unchanged existing promo redemption without redeeming it again', async () => {
        const promo = await models.Promotion.create({
            promotion_code: 'RETRY-FIXTURE', promotion_name: 'Disposable retry coupon',
            promotion_type: 'fixed_amount', discount_value: 5, usage_limit: 1,
            start_date: new Date(Date.now() - 3600000), end_date: new Date(Date.now() + 3600000), status: 'active'
        });
        const campaign = await models.DiscountCampaign.findOne({ where: { campaign_name: 'Fixture discount' } });
        const allow = campaign.allow_promo_code;
        await campaign.update({ allow_promo_code: true });
        try {
            const f = await retryFixture('registered', 'failed', promo.promotion_code);
            await f.release();
            f.approve();
            assert.equal(Number((await promo.reload()).used_count), 1);
            assert.equal((await f.read()).continuation.action, 'dispatch_replacement');
            await promo.update({ discount_value: 6 });
            assert.equal((await f.read()).continuation.reason, 'REQUOTE_REQUIRED');
            await promo.update({ discount_value: 5 });
            const retry = await f.post({ replacementAttemptId: String(f.prior.id) });
            assert.ok(retry.attemptId);
            assert.equal(Number((await promo.reload()).used_count), 1);
            assert.equal(await models.OrderPromotion.count({ where: { order_id: f.id } }), 1);
        } finally {
            await campaign.update({ allow_promo_code: allow });
        }
    });



    await t.test('refund request approval and synthetic execution preserve financial and fulfilment invariants', async () => {
        const { createGatewayRefundWorkflow } = require('../services/gatewayRefundWorkflow');
        const { createGatewayRefund } = require('../services/gatewayRefundService');
        const { createGatewayRefundSettlement } = require('../services/gatewayRefundSettlementService');
        const refundEnv = { ...env, PAYABLE_REFUND_WEBHOOK_URL: env.PAYABLE_ORIGIN_DOMAIN + '/refund-fixture' };
        const buyer = await prepare('registered');
        const p = await models.Payment.findOne({ where: { order_id: buyer.id } });
        const invoice = await models.Invoice.findOne({ where: { order_id: buyer.id } });
        const order = await models.Order.findByPk(buyer.id);
        const ledger = '/gateway-admin/refund-workflow';
        const ctx = ledger + '/payments/' + p.id;
        const op = await models.User.create({ email: 'refund-requester@example.invalid',
            password_hash: await bcrypt.hash(password, 4), email_verified_at: new Date() });
        const requesterRole = await models.Role.create({ name: 'Fixture refund requester' });
        for (const name of ['payments.view', 'payments.create']) {
            const [permission] = await models.Permission.findOrCreate({ where: { name }, defaults: { module: 'payments' } });
            await requesterRole.addPermission(permission);
        }
        await op.addRole(requesterRole);
        const login = await request('/auth/login', { body: { email: op.email, password } });
        const requester = { Authorization: 'Bearer ' + login.data.token };
        const input = (amount, idempotencyKey = randomUUID()) =>
            ({ amount, confirmed: true, reason: 'customer_return', idempotencyKey });
        const create = (body, status = 200) => request(ctx, { headers: requester, body, status });
        const decide = (id, action, headers = admin, status = 200) => request(ledger + '/requests/' + id + '/' + action, {
            headers, body: { confirmed: true }, status
        });
        const read = () => request(ctx, { headers: requester });

        await request(ctx, { status: 401 });
        await request(ctx, { headers: admin, body: input('1.00'), status: 403 });
        assert.equal((await read()).reason, 'PAYMENT_NOT_REFUNDABLE');
        await create(input('1.00'), 409);

        const { attemptId } = await request(buyer.route + '/session', { headers: buyer.headers, body: {} });
        const attempt = await models.GatewayPaymentAttempt.findByPk(attemptId);
        const paid = scenario.notification(attempt);
        await callback(paid);
        assert.equal((await settlement.settle(await digest(paid))).status, 'settled');
        const stockBefore = await stock.reload();
        const onHand = stockBefore.quantity_on_hand;
        const deliveryBefore = (await models.Delivery.findAll({ where: { order_id: order.id } })).map(row => row.toJSON());
        const initial = await read();
        assert.equal(initial.balance.availableAmount, '130.00');
        assert.equal(initial.dispatchEnabled, false);

        const report = () => require('../services/gatewayFinancialReportService').getVerifiedCollections({
            sequelize: models.sequelize, scope: 'synthetic',
            range: { start: date + ' 00:00:00', endExclusive: '2099-01-01 00:00:00' }
        });
        const before = await report();
        for (const invalid of ['0.00', '-1.00', '0.001', 'Infinity', 1]) await create(input(invalid), 400);
        assert.equal((await create(input('130.01'), 409)).code, 'REFUND_EXCEEDS_BALANCE');

        await invoice.reload();
        await invoice.update({ balance_amount: '1.00' });
        assert.equal((await read()).reason, 'INVOICE_ASSOCIATION_CONFLICT');
        await create(input('1.00'), 409);
        await invoice.update({ balance_amount: '0.00' });

        const writeAudit = models.AuditLog.create;
        models.AuditLog.create = async function(row, options) {
            if (row.module === 'payment_gateway_refunds' && row.action === 'request') throw new Error('fixture audit failure');
            return writeAudit.call(this, row, options);
        };
        try {
            await create(input('1.00'), 503);
        } finally {
            models.AuditLog.create = writeAudit;
        }
        assert.equal((await read()).balance.availableAmount, '130.00');
        assert.equal(await models.GatewayRefund.count({ where: { attempt_id: attemptId } }), 0);

        const concurrent = await Promise.all([
            create(input('130.00'), [200,409]), create(input('60.00'), [200,409])
        ]);
        assert.equal(concurrent.filter(row => row.refundId).length, 1, JSON.stringify(concurrent));
        assert.equal(concurrent.filter(row => row.code === 'REFUND_EXCEEDS_BALANCE').length, 1);
        const reserved = concurrent.find(row => row.refundId);
        await decide(reserved.refundId, 'reject');
        assert.equal((await read()).balance.availableAmount, '130.00');

        const full = await create(input('130.00'));
        assert.equal((await read()).balance.availableAmount, '0.00');
        await decide(full.refundId, 'withdraw', requester);
        assert.equal((await read()).balance.availableAmount, '130.00');

        const form = input('30.00');
        const partial = await create(form);
        assert.deepEqual(await create(form), partial);
        assert.equal((await create({ ...form, amount: '31.00' }, 409)).code, 'REFUND_IDEMPOTENCY_CONFLICT');
        await decide(partial.refundId, 'approve', requester, 403);
        const updatePermission = await models.Permission.findOne({ where: { name: 'payments.update' } });
        await requesterRole.addPermission(updatePermission);
        assert.equal((await decide(partial.refundId, 'approve', requester, 403)).code, 'REFUND_OPERATOR_CONFLICT');
        const approved = await decide(partial.refundId, 'approve');
        assert.equal(approved.approvedBy, String(operator.id));
        assert.ok(approved.approvedAt);
        assert.deepEqual(await decide(partial.refundId, 'approve'), approved);
        const approvalEvents = await models.AuditLog.count({ where: { entity_id: partial.refundId,
            module: 'payment_gateway_refunds', action: 'approve' } });
        assert.equal(approvalEvents, 1);
        assert.equal((await p.reload()).payment_status, 'paid');
        const operational = (await read()).requests.find(row => row.refundId === partial.refundId);
        assert.equal(operational.providerStatus, null);
        const held = await report();
        const amount = require('../utils/paymentAmount').amountMinorUnits;
        assert.equal(held.netCollectedAmount, before.netCollectedAmount);
        const minorOrZero = value => /^0+(\.0+)?$/.test(value) ? 0n : amount(value);
        assert.equal(minorOrZero(held.reservedRefundAmount) - minorOrZero(before.reservedRefundAmount), 3000n);

        await invoice.update({ total_amount: '129.99' });
        assert.equal((await decide(partial.refundId, 'prepare', admin, 409)).code, 'FINANCIAL_REVIEW_REQUIRED');
        await invoice.update({ total_amount: '130.00' });
        await decide(partial.refundId, 'prepare');
        const disabled = createGatewayRefundWorkflow({ models, env: refundEnv });
        await assert.rejects(disabled.executeSynthetic({ refundId: partial.refundId, operatorId: operator.id }),
            { code: 'REFUND_EXECUTION_DISABLED' });
        await request(ledger + '/requests/' + partial.refundId + '/execute', {
            headers: admin, body: { confirmed: true }, status: 404
        });
        let dispatches = 0;
        const timeout = createGatewayRefundWorkflow({ models, env: refundEnv, syntheticTransport: async payload => {
            dispatches++;
            assert.equal(payload.refundAmount, '30.00');
            assert.equal(payload.orderId, paid.payableOrderId);
            throw new Error('private fixture timeout');
        } });
        await invoice.update({ balance_amount: '1.00' });
        await assert.rejects(timeout.executeSynthetic({ refundId: partial.refundId, operatorId: operator.id }),
            { code: 'FINANCIAL_REVIEW_REQUIRED' });
        assert.equal(dispatches, 0);
        await invoice.update({ balance_amount: '0.00' });
        assert.equal((await timeout.executeSynthetic({ refundId: partial.refundId, operatorId: operator.id })).status, 'unknown');
        await assert.rejects(timeout.executeSynthetic({ refundId: partial.refundId, operatorId: operator.id }),
            { code: 'REFUND_STATE_CONFLICT' });
        await decide(partial.refundId, 'withdraw', requester, 409);
        assert.equal(dispatches, 1);
        assert.equal((await read()).balance.reservedAmount, '30.00');

        const refundService = createGatewayRefund({ models, env: refundEnv });
        async function prove(refundId, status, options = {}) {
            const refund = await models.GatewayRefund.findByPk(refundId);
            const data = { orderId: paid.payableOrderId, refundTransactionId: randomUUID() };
            const { createHash } = require('node:crypto');
            const hash = text => createHash('sha512').update(text).digest('hex').toUpperCase();
            data.checkValue = hash([data.orderId, data.refundTransactionId, hash(refundEnv.PAYABLE_BUSINESS_TOKEN)].join('|'));
            const evidence = await refundService.ingest(data);
            const result = createGatewayRefundSettlement({ models, env: refundEnv, verifySyntheticOutcome: async () => ({
                source: 'synthetic_test', status, currency: 'LKR', amount: refund.amount, refundRef: refund.refund_ref,
                orderId: data.orderId, refundTransactionId: data.refundTransactionId, ...options
            }) });
            return () => result.settle({ attemptId, refundRef: refund.refund_ref, digest: evidence.digest });
        }
        const finishPartial = await prove(partial.refundId, 'completed');
        assert.equal((await finishPartial()).status, 'completed');
        assert.equal((await finishPartial()).alreadySettled, true);
        assert.equal((await p.reload()).payment_status, 'partially_refunded');
        assert.equal((await read()).requests.find(row => row.refundId === partial.refundId).failureCategory, null);
        assert.equal((await read()).balance.availableAmount, '100.00');

        const accepted = createGatewayRefundWorkflow({ models, env: refundEnv, syntheticTransport: async () => ({ accepted: true }) });
        let cancelledId;
        for (const status of ['failed', 'cancelled']) {
            const requestRow = await create(input('5.00'));
            await decide(requestRow.refundId, 'approve');
            await decide(requestRow.refundId, 'prepare');
            assert.equal((await accepted.executeSynthetic({ refundId: requestRow.refundId, operatorId: operator.id })).status, 'pending');
            const finish = await prove(requestRow.refundId, status);
            assert.equal((await finish()).status, status);
            assert.equal((await finish()).alreadySettled, true);
            assert.equal((await read()).balance.availableAmount, '100.00');
            assert.equal((await p.reload()).payment_status, 'partially_refunded');
            if (status === 'cancelled') cancelledId = requestRow.refundId;
        }

        const remainder = await create(input('100.00'));
        await decide(remainder.refundId, 'approve');
        await decide(remainder.refundId, 'prepare');
        const prepared = await Promise.allSettled([
            accepted.executeSynthetic({ refundId: remainder.refundId, operatorId: operator.id }),
            accepted.executeSynthetic({ refundId: remainder.refundId, operatorId: operator.id })
        ]);
        assert.equal(prepared.filter(result => result.status === 'fulfilled').length, 1);
        const finish = await prove(remainder.refundId, 'completed');
        const invoiceUpdate = models.Invoice.prototype.update;
        models.Invoice.prototype.update = function(values, options) {
            if (values.status === 'refunded') throw new Error('fixture invoice update failure');
            return invoiceUpdate.call(this, values, options);
        };
        try {
            await assert.rejects(finish(), /fixture invoice update failure/);
        } finally {
            models.Invoice.prototype.update = invoiceUpdate;
        }
        assert.equal((await p.reload()).payment_status, 'partially_refunded');
        const [beforeRetry] = await models.sequelize.query(
            'SELECT refund_id FROM gateway_invoice_refund_adjustments WHERE invoice_id=?',
            { replacements: [invoice.id] });
        assert.equal(beforeRetry.length, 1);
        assert.equal((await finish()).status, 'completed');
        assert.equal((await p.reload()).payment_status, 'refunded');
        assert.equal((await order.reload()).payment_status, 'refunded');
        assert.equal((await invoice.reload()).status, 'refunded');
        assert.equal(invoice.total_amount, '130.00');
        assert.equal((await read()).balance.availableAmount, '0.00');
        const [adjustments] = await models.sequelize.query(
            'SELECT amount FROM gateway_invoice_refund_adjustments WHERE invoice_id=? ORDER BY refund_id',
            { replacements: [invoice.id] });
        assert.deepEqual(adjustments.map(row => row.amount), ['30.00', '100.00']);
        assert.equal(Number((await stock.reload()).quantity_on_hand), Number(onHand));
        assert.deepEqual((await models.Delivery.findAll({ where: { order_id: order.id } })).map(row => row.toJSON()), deliveryBefore);
        assert.equal(minorOrZero(before.netCollectedAmount) - minorOrZero((await report()).netCollectedAmount), 13000n);
        const late = await prove(cancelledId, 'completed');
        assert.equal((await late()).reason, 'LATE_REFUND_SUCCESS');
        assert.equal((await p.reload()).payment_status, 'refunded');
        await assert.rejects(require('../migrations/20261215110000-create-gateway-refund-requests')
            .down(models.sequelize.getQueryInterface()), /Preserve gateway refund request history/);

        const conflicted = await prepare('registered');
        const { attemptId: conflictingId } = await request(conflicted.route + '/session', { headers: conflicted.headers, body: {} });
        const conflictingAttempt = await models.GatewayPaymentAttempt.findByPk(conflictingId);
        const paidFrame = scenario.notification(conflictingAttempt);
        await callback(paidFrame);
        assert.equal((await settlement.settle(await digest(paidFrame))).status, 'settled');
        const conflictPath = ledger + '/payments/' + conflictingAttempt.payment_id;
        const heldRequest = await request(conflictPath, { headers: requester, body: input('5.00') });
        const discrepancy = scenario.notification(conflictingAttempt, 'amount-mismatch');
        await callback(discrepancy);
        assert.equal((await settlement.settle(await digest(discrepancy))).reason, 'AMOUNT_MISMATCH');
        assert.equal((await decide(heldRequest.refundId, 'approve', admin, 409)).code, 'FINANCIAL_REVIEW_REQUIRED');
        assert.equal((await request(conflictPath, { headers: requester })).balance.reservedAmount, '5.00');
    });



    await t.test('manual notification retry requires verified safe history, revalidates state and schedules one captured delivery', async () => {
        const f = await prepare('registered');
        const { attemptId } = await request(f.route + '/session', { headers: f.headers, body: {} });
        const attempt = await models.GatewayPaymentAttempt.findByPk(attemptId);
        const frame = scenario.notification(attempt);
        await callback(frame);
        assert.equal((await settlement.settle(await digest(frame))).status, 'settled');
        const payment = await models.Payment.findByPk(attempt.payment_id);
        const order = await models.Order.findByPk(f.id);
        const invoice = await models.Invoice.findOne({ where: { order_id: f.id } });
        const subject = '/gateway-admin/notification-retries/' + payment.id;
        const inspect = () => request(subject, { headers: admin });
        const body = { confirmed: true, idempotencyKey: randomUUID() };
        const schedule = (status = 200, payload = body, headers = admin) => request(subject, { headers, body: payload, status });
        const db = models.sequelize;
        async function outbox() {
            const [[row]] = await db.query('SELECT * FROM gateway_payment_outbox WHERE payment_id=?', { replacements: [payment.id] });
            return row;
        }

        // Avoid working unrelated fixture events in this dedicated lease test.
        await db.query("UPDATE gateway_payment_outbox SET available_at=NOW()+INTERVAL 1 DAY WHERE payment_id<>? AND status='pending'",
            { replacements: [payment.id] });
        await schedule(401, body, {});
        const viewer = await models.User.create({ email: 'notification-viewer@example.invalid',
            password_hash: await bcrypt.hash(password, 4), email_verified_at: new Date() });
        const viewerRole = await models.Role.create({ name: 'Fixture notification read only' });
        await viewerRole.addPermission(await models.Permission.findOne({ where: { name: 'payments.view' } }));
        await viewer.addRole(viewerRole);
        const viewerLogin = await request('/auth/login', { body: { email: viewer.email, password } });
        const viewerHeaders = { Authorization: 'Bearer ' + viewerLogin.data.token };
        assert.equal((await request(subject, { headers: viewerHeaders })).reason, 'awaiting_delivery');
        await schedule(403, body, viewerHeaders);
        await schedule(400, { ...body, confirmed: false });

        const temporaryTransport = async () => { throw new DeliveryFailure('not_accepted'); };
        for (let number = 1; number <= 5; number++) {
            assert.equal(await deliverNextPaidInvoice({ models, transport: temporaryTransport }), number < 5 ? 'retry' : 'failed');
            if (number === 1) {
                assert.equal((await inspect()).reason, 'automatic_retry_scheduled');
                await schedule(409);
            }
            if (number < 5) await db.query('UPDATE gateway_payment_outbox SET available_at=NOW(3) WHERE payment_id=?',
                { replacements: [payment.id] });
        }
        const failed = await outbox();
        assert.equal(Number(failed.attempts), 5);
        assert.equal((await inspect()).canRetry, true);

        await order.update({ customer_email: null });
        assert.equal((await inspect()).reason, 'recipient_invalid');
        await order.update({ customer_email: email });
        await customer.update({ email: 'changed@example.invalid' });
        assert.equal((await inspect()).reason, 'recipient_changed');
        await schedule(409);
        await customer.update({ email });
        await invoice.update({ status: 'draft' });
        assert.equal((await inspect()).reason, 'financial_state_conflict');
        await invoice.update({ status: 'paid' });
        await payment.update({ payment_status: 'pending' });
        assert.equal((await inspect()).reason, 'financial_state_conflict');
        await payment.update({ payment_status: 'paid' });
        const signedDigest = await digest(frame);
        const evidenceState = status => db.query('UPDATE gateway_payment_evidence SET status=? WHERE event_digest=?',
            { replacements: [status, signedDigest] });
        await evidenceState('needs_reconciliation');
        assert.equal((await inspect()).reason, 'reconciliation_required');
        await schedule(409);
        await evidenceState('settled');

        const record = models.AuditLog.create;
        models.AuditLog.create = async (...args) => {
            if (args[0].module === 'gateway_notification_retry') throw new Error('disposable audit failure');
            return record.apply(models.AuditLog, args);
        };
        try {
            await schedule(503);
        } finally {
            models.AuditLog.create = record;
        }
        assert.equal((await outbox()).status, 'failed');
        assert.equal((await outbox()).manual_retry_attempt, null);

        const scheduled = await Promise.all([schedule(), schedule()]);
        assert.deepEqual(scheduled[0], scheduled[1]);
        const reserved = await outbox();
        assert.equal(reserved.status, 'pending');
        assert.equal(Number(reserved.attempts), 5);
        assert.equal(Number(reserved.manual_retry_attempt), 6);
        const status = await inspect();
        assert.equal(status.reason, 'manual_retry_scheduled');
        assert.equal(status.audit.length, 1);
        assert.equal(status.audit[0].operatorId, String(operator.id));
        assert.equal(status.audit[0].previousFailure, 'not_accepted');
        assert.equal(status.recipientMasked, 'r***@***');
        assert.doesNotMatch(JSON.stringify(status), /example\.invalid/);

        let release;
        let started;
        const entered = new Promise(resolve => { started = resolve; });
        const held = new Promise(resolve => { release = resolve; });
        let deliveries = 0;
        const running = deliverNextPaidInvoice({ models, transport: async message => {
            deliveries++;
            started(message);
            await held;
            return { accepted: true, reference: 'captured-manual-2468' };
        } });
        try {
            const message = await Promise.race([entered, running.then(result => { throw Error('Worker ended before capture: ' + result); })]);
            assert.equal(message.idempotencyKey, 'gateway-payment-confirmed:' + payment.id);
            assert.equal(message.attachments[0].invoiceNumber, invoice.invoice_number);
            assert.match(message.attachments[0].content.toString('latin1'), /^%PDF-/);
            assert.equal(message.to, email);
            assert.equal((await inspect()).reason, 'active_claim');
            await schedule(409, { confirmed: true, idempotencyKey: randomUUID() });
            assert.equal(await deliverNextPaidInvoice({ models, transport: assert.fail }), 'idle');
        } finally {
            release();
            await running;
        }
        assert.equal(await running, 'sent');
        const accepted = await inspect();
        assert.equal(accepted.reason, 'accepted');
        assert.equal(accepted.attempts, 6);
        assert.equal(accepted.acceptanceReferenceSuffix, '…2468');
        assert.equal(accepted.audit.length, 1);
        await schedule(409, { confirmed: true, idempotencyKey: randomUUID() });
        assert.equal(deliveries, 1);
        assert.equal((await payment.reload()).payment_status, 'paid');
        const [[total]] = await db.query('SELECT COUNT(*) AS total FROM gateway_payment_outbox WHERE payment_id=?',
            { replacements: [payment.id] });
        assert.equal(Number(total.total), 1);
        await assert.rejects(require('../migrations/20261215120000-add-gateway-notification-manual-retry')
            .down(db.getQueryInterface()), /Preserve gateway notification retry allowances/);
    });


    await t.test('all-age queues remain discoverable without changing settlement, refunds or stock', async () => {
        const db = models.sequelize;
        const ops = '/gateway-admin/operations/';
        const query = (section, params = {}, status = 200) => request(ops + section + '?' + new URLSearchParams(params),
            { headers: admin, status });
        const back = { mode: 'backlog' };
        const fixtures = [];
        for (const [days, attemptType] of [[0, null], [7, null], [8, null], [31, 'unknown'], [91, 'legacy_unknown'], [900, 'payable_sdk_sandbox']]) {
            const f = await prepare('registered');
            if (days === 31) {
                const started = await request(f.route + '/session', { headers: f.headers, body: {} });
                const attempt = await models.GatewayPaymentAttempt.findByPk(started.attemptId);
                await callback(scenario.notification(attempt, 'failure'));
                await attempt.update({ status: 'unknown' });
            }
            const payment = await models.Payment.findOne({ where: { order_id: f.id } });
            if (days >= 91) await models.GatewayPaymentAttempt.create({
                provider: 'payable', environment: 'sandbox', provenance: attemptType,
                order_id: f.id, payment_id: payment.id, merchant_invoice_ref: 'BACKLOG-AGE-' + days,
                expected_amount: payment.amount, currency: 'LKR', status: 'awaiting_payment'
            });
            const hours = days * 24 + 1;
            await db.query('UPDATE orders SET created_at=TIMESTAMPADD(HOUR, ?, NOW(3)) WHERE id=?',
                { replacements: [-hours, f.id] });
            await db.query('UPDATE gateway_payment_attempts SET created_at=TIMESTAMPADD(HOUR, ?, NOW(3)) WHERE order_id=?',
                { replacements: [-hours, f.id] });
            fixtures.push({ days, order: f.id, payment: String(payment.id), reference: payment.payment_reference,
                amount: Number(payment.amount) });
        }
        const find = days => fixtures.find(row => row.days === days);
        const physical = Number((await stock.reload()).quantity_on_hand);
        const reserved = Number(stock.quantity_reserved);
        const all = await query('unresolved', { ...back, limit: 50 });
        assert.equal(all.rows[0].paymentId, find(900).payment);
        for (const fixture of fixtures) assert.ok(all.rows.some(row => row.paymentId === fixture.payment));
        for (const [age, days] of [['under_day', 0], ['days_1_7', 7], ['days_8_30', 8], ['days_31_90', 31], ['over_90_days', 91]]) {
            const response = await query('unresolved', { ...back, age, reference: find(days).reference });
            assert.equal(response.rows[0].paymentId, find(days).payment);
            const wrong = await query('unresolved', { ...back, age, reference: find(days === 0 ? 91 : 0).reference });
            assert.equal(wrong.rows.length, 0);
        }
        const old = await query('unresolved', { ...back, reference: 'BACKLOG-AGE-900', reservationState: 'reserved', inactivity: 'inactive' });
        assert.equal(old.rows[0].paymentId, find(900).payment);
        const unknown = all.rows.find(row => row.paymentId === find(31).payment);
        assert.equal(unknown.attemptStatus, 'unknown');
        assert.equal(Number(unknown.signedDecline), 1);
        assert.equal((await query('unresolved', { ...back, environment: 'unclassified', reference: find(7).reference })).rows[0].provenance, 'unclassified');
        assert.equal((await query('unresolved', { mode: 'history', reference: find(900).reference })).rows.length, 0);
        const recentOrder = await models.Order.findByPk(find(0).order);
        const fixtureDate = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Colombo',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(new Date(recentOrder.created_at));

        assert.equal((await query('unresolved', {
            mode: 'history',
            from: fixtureDate,
            to: fixtureDate,
            reference: find(0).reference
        })).rows.length, 1);
        await query('unresolved', { ...back, from: date }, 400);
        await query('unresolved', { ...back, limit: 51 }, 400);
        await query('unresolved', { ...back, age: 'invalid' }, 400);
        await request(ops + 'unresolved?mode=backlog', { status: 401 });

        const paid = await query('transactions', { paymentStatus: 'paid', limit: 50 });
        for (const row of paid.rows) assert.ok(!all.rows.some(entry => entry.paymentId === row.paymentId));
        const terminal = (await query('attempts', { attemptStatus: 'cancelled', limit: 50 })).rows
            .find(row => row.terminalOutcome === 'VERIFIED_TERMINAL_CANCELLATION');
        assert.ok(terminal);
        assert.ok(!all.rows.some(row => row.paymentId === terminal.paymentId));

        const noFinality = await models.Payment.findByPk(find(31).payment);
        await noFinality.update({ payment_status: 'failed' });
        assert.equal((await query('unresolved', { ...back, reference: find(31).reference })).rows[0].paymentStatus, 'failed');
        await noFinality.update({ payment_status: 'pending' });

        const live = await models.GatewayPaymentAttempt.create({
            provider: 'payable', environment: 'live', provenance: 'live_provider', order_id: find(7).order,
            payment_id: find(7).payment, merchant_invoice_ref: 'LIVE-ISOLATION-FIXTURE',
            expected_amount: find(7).amount, currency: 'LKR', status: 'awaiting_payment'
        });
        assert.equal((await query('unresolved', { ...back, reference: find(7).reference })).rows.length, 0);
        await live.destroy();

        const prior = await models.GatewayPaymentAttempt.create({
            provider: 'payable', environment: 'sandbox', provenance: 'legacy_unknown', order_id: find(91).order,
            payment_id: find(91).payment, merchant_invoice_ref: 'BACKLOG-PRIOR-FIXTURE',
            expected_amount: find(91).amount, currency: 'LKR', status: 'failed'
        });
        assert.equal((await query('unresolved', { ...back, reference: 'BACKLOG-PRIOR-FIXTURE' })).rows.length, 1);
        await prior.destroy();

        const secondLocation = await models.InventoryLocation.create({
            code: 'BACKLOG-SECOND', name: 'Fixture secondary online', location_type: 'online'
        });
        const secondaryStock = await models.InventoryStock.create({ ...product, location_id: secondLocation.id,
            quantity_on_hand: 1, quantity_reserved: 1 });
        await db.query(`INSERT INTO order_stock_reservations (order_id,stock_id,quantity,status)
            VALUES (?,?,1,'reserved')`, { replacements: [find(900).order, secondaryStock.id] });
        const multi = await query('unresolved', { ...back, reference: find(900).reference, reservationState: 'reserved' });
        assert.equal(multi.rows.length, 1);
        assert.equal(Number(multi.rows[0].amount), find(900).amount);
        assert.equal((await reservations(find(900).order)).length, 2);

        const [plan] = await db.query(`EXPLAIN SELECT p.id FROM payments p JOIN orders o ON o.id=p.order_id
            WHERE p.payment_method='card' AND p.payment_status='pending' AND o.order_type='online'
            ORDER BY o.created_at,p.id LIMIT 26`);
        assert.equal(plan.length, 2);
        assert.ok(plan.some(row => row.possible_keys?.includes('PRIMARY') || row.key === 'PRIMARY'));

        const p1 = await query('unresolved', { ...back, limit: 2 });
        const p2 = await query('unresolved', { ...back, limit: 2, page: 2 });
        assert.deepEqual([...p1.rows, ...p2.rows].map(row => row.paymentId), all.rows.slice(0, 4).map(row => row.paymentId));
        const refundable = paid.rows.find(row => row.attemptId && row.provenance === 'synthetic_test');
        assert.ok(refundable);
        for (const status of ['pending', 'unknown']) {
            await models.GatewayRefund.create({ attempt_id: refundable.attemptId, provider: 'payable',
                environment: 'sandbox', refund_ref: 'ALL-AGE-FIXTURE-' + status, amount: '1.00', status });
        }
        const [refunds] = await db.query("SELECT id, status, refund_ref FROM gateway_refunds WHERE status IN ('pending','unknown')");
        const ids = refunds.map(row => row.id);
        if (ids.length) await db.query('UPDATE gateway_refunds SET created_at=NOW()-INTERVAL 2 YEAR WHERE id IN (?)', { replacements: [ids] });
        const oldRefunds = await query('refunds', { ...back, limit: 50 });
        assert.ok(refunds.length > 0);
        assert.ok(refunds.every(refund => oldRefunds.rows.some(row => row.refundReference === refund.refund_ref)));
        for (const status of ['pending', 'unknown']) {
            const result = await query('refunds', { ...back, refundStatus: status, reference: 'ALL-AGE-FIXTURE-' + status });
            assert.equal(result.rows[0].refundStatus, status);
            assert.ok(Number(result.rows[0].reservedAmount) >= 2);
        }
        assert.ok((await query('refunds', { mode: 'history', refundStatus: 'completed' })).rows.length > 0);
        const [cases] = await db.query(`SELECT r.id FROM gateway_reconciliation r JOIN audit_logs log
            ON log.entity_id=CAST(r.id AS CHAR CHARACTER SET ascii)
            WHERE r.evidence_kind='payment' AND r.reason_code='REFERENCE_CONFLICT'
                AND log.module='payment_gateway_operations' AND log.action='review_complete' LIMIT 1`);
        assert.ok(cases.length);
        await db.query('UPDATE gateway_reconciliation SET created_at=NOW()-INTERVAL 2 YEAR WHERE id=?', { replacements: [cases[0].id] });
        const recon = await query('reconciliation', { ...back, limit: 50 });
        assert.ok(recon.rows.some(row => row.id === String(cases[0].id) && row.reviewStatus === 'review_complete'));
        const [failed] = await db.query("SELECT payment_id FROM gateway_payment_outbox WHERE status='failed' LIMIT 2");
        assert.ok(failed.length);
        await db.query(`UPDATE gateway_payment_outbox SET last_attempt_at=NOW()-INTERVAL 2 YEAR,
            failure_category='acceptance_unknown' WHERE payment_id=?`, { replacements: [failed[0].payment_id] });
        const pendingNotices = await query('notifications', { ...back, limit: 50 });
        assert.ok(pendingNotices.rows.some(row => row.paymentId === String(failed[0].payment_id)
            && row.failureCategory === 'acceptance_unknown'));
        const historyNotices = await query('notifications', { mode: 'history', notification: 'sent' });
        assert.ok(historyNotices.rows.length > 0);
        const summary = await query('overview', { from: '2001-01-01', to: '2001-01-01' });
        assert.equal(Number(summary.unresolvedPayments), all.rows.length);
        assert.equal(Number(summary.pendingRefunds), oldRefunds.rows.length);
        assert.equal(Number(summary.reconciliationCases), recon.rows.length);
        assert.equal(Number(summary.deliveryFailures), pendingNotices.rows.length);
        assert.ok(Number(summary.oldestUnresolvedMinutes) > 899 * 1440);
        assert.equal(Number(summary.settledValue), 0);
        assert.ok(Number(summary.unresolvedSdkValue) >= find(900).amount);

        assert.equal(Number((await stock.reload()).quantity_on_hand), physical);
        assert.equal(Number(stock.quantity_reserved), reserved);
        const order = await models.Order.findByPk(find(900).order);
        const payment = await models.Payment.findByPk(find(900).payment);
        assert.equal(order.status, 'pending');
        assert.equal(payment.payment_status, 'pending');
        assert.equal((await reservations(order.id))[0].status, 'reserved');
        const [afterRefunds] = await db.query("SELECT id, status, refund_ref FROM gateway_refunds WHERE status IN ('pending','unknown')");
        assert.deepEqual(afterRefunds, refunds);
    });

    await t.test('live operations isolate sandbox records and require matching success evidence', async () => {
        const db = models.sequelize;
        const { liveEnv } = require('./fixtures/payableLiveFixture');
        const identity = require('../config/payableLiveDatabaseIdentity');
        const original = identity.verifyPayableLiveDatabaseIdentity;
        let checks = 0;
        identity.verifyPayableLiveDatabaseIdentity = async (connection, configuration, transaction) => {
            assert.equal(connection, db);
            assert.equal(configuration.DB_NAME, 'southwes_prod');
            assert.equal(transaction.sequelize, db);
            assert.ok(!transaction.finished);
            checks++;
            return true;
        };
        try {
            // Only in the disposable database: reclassify a known settled fixture.
            const [candidates] = await db.query(`SELECT a.id, a.payment_id, a.merchant_invoice_ref,
                e.id evidence_id, p.payment_reference, p.amount
                FROM gateway_payment_attempts a JOIN gateway_payment_evidence e
                    ON e.provider=a.provider AND e.environment=a.environment
                    AND e.merchant_invoice_ref=a.merchant_invoice_ref
                    AND e.provider_transaction_id=a.provider_transaction_id
                JOIN payments p ON p.id=a.payment_id JOIN orders o ON o.id=a.order_id
                JOIN invoices i ON i.order_id=o.id
                WHERE a.provenance='synthetic_test' AND a.status='confirmed' AND e.status='settled'
                    AND p.payment_status='paid' AND o.payment_status='paid'
                    AND i.status='paid' AND i.balance_amount=0 AND i.paid_amount=p.amount
                    AND i.total_amount=p.amount AND BINARY i.invoice_number=BINARY o.invoice_number
                    AND (i.customer_id <=> o.customer_id)
                    AND (SELECT COUNT(*) FROM invoices i2 WHERE i2.order_id=o.id)=1
                    AND (SELECT COUNT(*) FROM payments p2 WHERE p2.order_id=o.id)=1
                    AND (SELECT COUNT(*) FROM gateway_payment_attempts other
                        WHERE other.payment_id=p.id OR other.order_id=o.id)=1
                    AND NOT EXISTS (SELECT 1 FROM gateway_refunds rf WHERE rf.attempt_id=a.id)
                LIMIT 1`);
            assert.equal(candidates.length, 1);
            const f = candidates[0];
            await db.query("UPDATE gateway_payment_attempts SET environment='live', provenance='live_provider' WHERE id=?",
                { replacements: [f.id] });
            await db.query("UPDATE gateway_payment_evidence SET environment='live' WHERE id=?",
                { replacements: [f.evidence_id] });
            const service = require('../services/gatewayOperationsService').createGatewayOperations({
                models, env: liveEnv()
            });
            const attempts = await service.list('attempts', { reference: f.merchant_invoice_ref });
            assert.equal(attempts.reportingScope, 'live');
            assert.equal(attempts.rows.length, 1);
            assert.equal(attempts.rows[0].provenance, 'live_provider');
            const sandbox = await service.list('attempts', { provenance: 'synthetic_test' });
            assert.equal(sandbox.rows.length, 0);
            const detail = await service.detail(String(f.payment_id));
            assert.equal(detail.evidence.length, 1);
            assert.equal(detail.evidence[0].status, 'settled');
            const [other] = await db.query(`SELECT payment_id FROM gateway_payment_attempts
                WHERE environment='sandbox' AND payment_id<>?
                AND NOT EXISTS (SELECT 1 FROM gateway_payment_attempts live
                    WHERE live.environment='live' AND live.payment_id=gateway_payment_attempts.payment_id)
                LIMIT 1`, { replacements: [f.payment_id] });
            assert.equal(other.length, 1);
            await assert.rejects(service.detail(String(other[0].payment_id)), { code: 'PAYMENT_UNAVAILABLE' });
            const report = () => require('../services/gatewayFinancialReportService').getVerifiedCollections({
                sequelize: db, scope: 'live', range: { start: '2000-01-01', endExclusive: '2099-01-01' }
            });
            const collected = await report();
            assert.equal(collected.verifiedPaymentCount, 1);
            assert.equal(Number(collected.grossCollectedAmount), Number(f.amount));
            const overview = await service.list('overview', {});
            assert.equal(overview.reportingScope, 'live');
            for (const name of ['transactions', 'unresolved', 'reconciliation', 'refunds', 'notifications', 'audit', 'integration']) {
                const result = await service.list(name, {});
                assert.equal(result.reportingScope, 'live');
            }
            await db.query("UPDATE gateway_payment_evidence SET status='needs_reconciliation' WHERE id=?",
                { replacements: [f.evidence_id] });
            const excluded = await report();
            assert.equal(excluded.verifiedPaymentCount, 0);
            assert.equal(excluded.reconciliationCount, 1);
            assert.equal(Number(excluded.grossCollectedAmount), 0);
            assert.ok(checks >= 10);
            identity.verifyPayableLiveDatabaseIdentity = async () => { throw new Error('LIVE_DATABASE_IDENTITY_MISMATCH'); };
            await assert.rejects(service.list('attempts', {}), /LIVE_DATABASE_IDENTITY_MISMATCH/);
        } finally {
            identity.verifyPayableLiveDatabaseIdentity = original;
        }
    });

});
