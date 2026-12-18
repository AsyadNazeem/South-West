'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { presentOrder, emailOrderItems, frozenComponentDetails } = require('../../services/orderPresentation');
const { loadOrderInvoiceData, generateInvoiceDocument } = require('../../services/invoicePdfService');
const { buildOrderConfirmationEmail, buildAdminNewOrderEmail, buildDeliveryTrackingEmail,
    sendOrderConfirmationEmail, sendAdminNewOrderEmail, sendDeliveryTrackingEmail } = require('../../services/emailService');

async function verify({ models, origin, request, customerToken, address, online, ordinary, guestToken, order, registered, five, multi,
    image, dailyOffer, products }) {
    const output = process.env.COMBO_PRESENTATION_OUTPUT;
    await fs.mkdir(output, { recursive: true });
    const permissionNames = ['orders.view', 'invoices.view', 'deliveries.view', 'deliveries.update', 'inventory.view',
        'combo_offers.view', 'combo_offers.update', 'combo_offers.create', 'combo_offers.allocate_stock',
        'combo_offers.publish', 'combo_offers.archive', 'inventory.update'];
    const staff = await models.User.create({ email: 'presentation-admin@example.invalid', password_hash: 'unused' });
    const role = await models.Role.create({ name: 'Presentation fixture' });
    const permissions = [];
    for (const name of permissionNames) {
        const [permission] = await models.Permission.findOrCreate({ where: { name }, defaults: { module: name.split('.')[0] } });
        permissions.push(permission);
    }
    await role.setPermissions(permissions);
    await staff.addRole(role);
    const staffToken = require('../../utils/jwt').generateToken({ userId: staff.id });
    const { hashSessionToken } = require('../../services/authService');
    await models.UserSession.create({ user_id: staff.id, refresh_token_hash: hashSessionToken(staffToken),
        expires_at: new Date(Date.now() + 3600000) });

    const tracked = (await request('GET', `/guest-checkout/orders/${order.id}/tracking`, { origin, guestToken })).data;
    assert.equal(tracked.items.length, 2);
    const trackedCombo = tracked.items.find(line => line.type === 'combo');
    assert.equal(trackedCombo.components.length, 2);
    assert.ok(trackedCombo.cover_image.startsWith('data:image/webp;base64,'));
    assert.equal(trackedCombo.components[0].warranty.name, 'One year warranty');
    assert.doesNotMatch(JSON.stringify(tracked), /location_id|allocated_unit_price|storage_key|transaction_reference|token_hash/);
    await request('GET', `/guest-checkout/orders/${order.id}/tracking`, { origin, guestToken: randomBytes(32).toString('hex'), status: 404 });
    await request('GET', `/guest-checkout/orders/${registered.id}/tracking`, { origin, guestToken, status: 404 });

    const history = (await request('GET', '/customer-orders', { origin, token: customerToken })).data;
    assert.ok(history.some(row => Number(row.id) === Number(registered.id) && row.items.some(line => line.type === 'combo')));
    assert.ok(history.every(row => Number(row.id) !== Number(order.id)));
    const detail = (await request('GET', `/customer-orders/${registered.id}`, { origin, token: customerToken })).data;
    assert.equal(detail.items.length, 2);
    assert.equal(detail.items.find(line => line.type === 'combo').components.length, 2);
    await request('GET', `/customer-orders/${order.id}`, { origin, token: customerToken, status: 404 });

    const adminRequest = async (method, url, body, expected = 200) => {
        const response = await fetch(origin + '/api' + url, {
            method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + staffToken },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = await response.json();
        assert.equal(response.status, expected, JSON.stringify(data));
        return data;
    };
    const admin = (await adminRequest('GET', `/orders/${registered.id}`)).data;
    const picked = admin.items.find(line => line.type === 'combo');
    assert.equal(picked.components.length, 2);
    assert.equal(picked.components[0].quantity, 1);
    assert.equal(picked.components[0].variant_sku, products[0].variant.variant_sku);
    for (const component of picked.components) {
        assert.equal(component.location_name, 'Catalogue online');
        assert.equal(component.location_id, picked.components[0].location_id);
    }
    assert.equal(picked.components[0].allocated_line_total, '3000.00');
    const covered = await frozenComponentDetails(picked.components.map(part => part.order_item_id), models);
    assert.equal(covered.get(picked.components[0].order_item_id).warranty.name, 'One year warranty');

    const adminInvoice = await models.Invoice.findOne({ where: { order_id: registered.id } });
    const invoice = (await adminRequest('GET', `/invoices/${adminInvoice.id}`)).data;
    assert.equal(invoice.items.length, 2);
    assert.equal(invoice.items.find(line => line.components).components.length, 2);
    assert.equal(invoice.totals.total, Number(registered.total_amount));

    async function document(saved, filename) {
        const record = await loadOrderInvoiceData(saved.id);
        const projected = await presentOrder(record, { images: false });
        const invoice = record.invoices[0];
        const resulting = await generateInvoiceDocument(invoice, projected);
        const filenamePath = path.join(output, filename);
        await fs.writeFile(filenamePath, resulting.content);
        const pdf = resulting.content.toString('latin1');
        assert.match(pdf, /Included:/);
        assert.equal((pdf.match(/FINAL TOTAL:/g) || []).length, 1);
        const renderedAmount = Number(invoice.total_amount).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        assert.ok(pdf.includes('FINAL TOTAL: LKR ' + renderedAmount) || pdf.includes('FINAL TOTAL: Rs. ' + renderedAmount),
            'Saved order total missing from PDF: ' + renderedAmount);
        return pdf;
    }
    await document(multi, 'combo-only-invoice.pdf');
    await document(registered, 'mixed-order-invoice.pdf');
    const multiPagePdf = await document(five, 'multi-page-invoice.pdf');
    assert.ok((multiPagePdf.match(/\/Type \/Page\b/g) || []).length > 1);

    const raw = await loadOrderInvoiceData(order.id);
    const grouped = await presentOrder(raw);
    const emailDetails = { orderNumber: order.order_number, customerName: 'Checkout Fixture',
        customerEmail: 'fixture@example.invalid', subtotal: raw.subtotal, shippingAmount: raw.shipping_amount,
        totalAmount: raw.total_amount, paymentMethod: 'cash', paymentStatus: 'Unpaid', items: emailOrderItems(grouped.items) };
    const [confirmation, notification, dispatch] = await Promise.all([
        buildOrderConfirmationEmail(emailDetails), buildAdminNewOrderEmail(emailDetails, ['admin@example.invalid']),
        buildDeliveryTrackingEmail({ email: emailDetails.customerEmail, customerName: emailDetails.customerName,
            orderNumber: order.order_number, trackingNumber: 'DISPOSABLE-TRACKING', courierName: 'Fixture Courier',
            orderDetails: { ...emailDetails, items: emailOrderItems(grouped.items, { formatted: true }),
                totalAmount: 'LKR ' + raw.total_amount } })
    ]);
    for (const [name, message] of [
        ['order-confirmation.html', confirmation], ['admin-order-notification.html', notification], ['dispatch-email.html', dispatch]
    ]) {
        assert.match(message.html, /Two Stop Kit/);
        assert.match(message.html, /Included:/);
        assert.doesNotMatch(message.html, /allocation_id|combo-private|guestCheckoutToken/);
        assert.ok(message.attachments.some(attachment => attachment.contentType === 'image/webp'));
        let html = message.html;
        for (const attachment of message.attachments) {
            if (attachment.cid) html = html.replaceAll('cid:' + attachment.cid, 'data:image/webp;base64,' + attachment.content.toString('base64'));
        }
        // The production email theme contains remote assets. Local previews do
        // not contact them.
        html = html.replace(/src="https?:[^"]+"/g, 'src=""');
        await fs.writeFile(path.join(output, name), html);
    }
    assert.equal((await sendOrderConfirmationEmail(emailDetails)).suppressed, true);
    assert.equal((await sendAdminNewOrderEmail(emailDetails)).suppressed, true);
    assert.equal((await sendDeliveryTrackingEmail({ orderDetails: emailDetails })).suppressed, true);

    const recorded = await models.Delivery.create({ order_id: order.id, delivery_reference: 'PACKAGE-FIXTURE',
        recipient_name: 'Checkout Fixture', address_line_1: 'Fixture Road', city: 'Colombo', country: 'Sri Lanka' });
    const movements = await models.InventoryStockMovement.count();
    const allocations = await models.ComboStockAllocationEvent.count();
    await adminRequest('PUT', `/deliveries/${recorded.id}`, {
        delivery_status: 'dispatched', courier_name: 'Fixture Courier', tracking_number: 'DISPOSABLE-TRACKING'
    });
    await recorded.reload();
    assert.equal(recorded.delivery_status, 'dispatched');
    assert.equal(await models.InventoryStockMovement.count(), movements);
    assert.equal(await models.ComboStockAllocationEvent.count(), allocations);
    await adminRequest('PUT', `/deliveries/${recorded.id}`, { delivery_status: 'returned' }, 409);

    const archived = await models.ComboOffer.findByPk(dailyOffer.id);
    // Change metadata after the purchase. Rendering must keep the frozen
    // purchased name and media.
    await archived.update({ name: 'Live catalogue name changed' });
    const unchanged = (await request('GET', `/guest-checkout/orders/${order.id}/tracking`, { origin, guestToken })).data;
    assert.equal(unchanged.items.find(line => line.type === 'combo').item.item_name, 'Two Stop Kit');
    assert.equal(unchanged.items.find(line => line.type === 'combo').cover_image, trackedCombo.cover_image);
    await archived.update({ name: 'Two Stop Kit' });

    const root = '/admin/combo-offers';
    let draft = (await adminRequest('POST', root, {
        name: 'Variant media fixture', slug: 'variant-media-fixture', sku: 'VARIANT-MEDIA-FIXTURE', base_price: '6500.00'
    }, 201)).data;
    draft = (await adminRequest('POST', root + '/' + draft.id + '/components', {
        revision: draft.revision, item_id: products[0].item.id
    })).data;
    const componentId = draft.component_id;
    const ordinaryImage = await models.ItemImage.findOne({ where: { item_id: products[1].item.id } });
    const variantsPath = root + '/' + draft.id + '/components/' + componentId + '/variants';
    const selections = [{ variant_id: products[0].variant.id, is_enabled: true, image_id: ordinaryImage.id }];
    await adminRequest('PUT', variantsPath, { revision: draft.revision, variants: selections }, 400);
    const valid = { variant_id: products[0].variant.id, is_enabled: true, image_id: image.id };
    draft = (await adminRequest('PUT', variantsPath, { revision: draft.revision, variants: [valid] })).data;
    let savedMapping = (await adminRequest('GET', root + '/' + draft.id)).data;
    assert.equal(String(savedMapping.components[0].eligibleVariants.find(row => row.is_enabled).image_id), String(image.id));
    draft = (await adminRequest('PUT', variantsPath, { revision: draft.revision, variants: [{ ...valid, image_id: null }] })).data;
    savedMapping = (await adminRequest('GET', root + '/' + draft.id)).data;
    assert.equal(savedMapping.components[0].eligibleVariants.find(row => row.is_enabled).image_id, null);

    if (process.env.COMBO_CUSTOMER_DIST) {
        const browser = await import('./comboOrderPresentationBrowser.mjs');
        await browser.verify({ origin, output, customerToken, staffToken, guestToken, guestOrderId: order.id,
            customerOrder: registered, adminOrderId: registered.id, draftId: draft.id, mediaId: String(image.id) });
    }

    if (process.env.COMBO_ACCEPTANCE_OUTPUT) {
        const acceptance = await import('./comboAcceptanceBrowser.mjs');
        await acceptance.verify({ models, origin, staffToken, address, online, ordinary, products, image });
    }

    // Exercise archival on the completed five-component order. Its cover
    // must survive after the current offer stops serving catalogue media.
    const fiveLine = await models.ComboOrderLine.findOne({ where: { order_id: five.id } });
    const fiveOffer = await models.ComboOffer.findByPk(fiveLine.combo_reference);
    await fiveOffer.update({ status: 'archived', archived_at: new Date() });
    const historical = await presentOrder(await loadOrderInvoiceData(five.id));
    assert.equal(historical.items[0].components.length, 5);
    assert.ok(historical.items[0].cover_image);
    const { ComboOrderLine } = models;
    const legacy = await presentOrder(raw, { models: { ...models, ComboOrderLine: {
        findAll: async options => (await ComboOrderLine.findAll(options)).map(line => ({
            ...line.toJSON(), snapshot: { ...line.snapshot, cover_thumbnail_webp: null }
        }))
    } } });
    assert.equal(legacy.items.find(line => line.type === 'combo').cover_image, null);
}

module.exports = { verify };
