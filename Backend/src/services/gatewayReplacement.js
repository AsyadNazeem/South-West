'use strict';

const { Op, QueryTypes } = require('sequelize');
const { amountMinorUnits } = require('../utils/paymentAmount');
const { requiresStagingProtection } = require('../config/stagingEnvironment');
const { parseWeight, addLineWeight } = require('./shippingWeight');

function isolatedReplacementEnabled(env) {
    return env.NODE_ENV === 'test' && env.PAYABLE_ENVIRONMENT === 'sandbox' &&
        (!env.APP_ENV || env.APP_ENV === 'test') &&
        (!process.env.APP_ENV || process.env.APP_ENV === 'test') &&
        env.PAYABLE_SDK_ENABLED !== 'true' && env.PAYABLE_LIVE_ENABLED !== 'true' &&
        env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED !== 'true' &&
        process.env.NODE_ENV === 'test' && process.env.GATEWAY_DISPOSABLE_TEST_RUNNER === 'true' &&
        !requiresStagingProtection(env) && !requiresStagingProtection();
}

const terminalCodes = {
    failed: 'VERIFIED_TERMINAL_FAILURE', cancelled: 'VERIFIED_TERMINAL_CANCELLATION', expired: 'VERIFIED_TERMINAL_EXPIRY'
};

function matchesSyntheticAttempt(attempt, order, payment) {
    return String(attempt.order_id) === String(order.id) && String(attempt.payment_id) === String(payment.id) &&
        attempt.provider === 'payable' && attempt.environment === 'sandbox' && attempt.provenance === 'synthetic_test' &&
        attempt.currency === 'LKR' && String(attempt.expected_amount) === String(payment.amount);
}

async function readTerminalHistory({ sequelize, attempts, order, payment, transaction, lock = false }) {
    if (!attempts.length || attempts.some(attempt => !matchesSyntheticAttempt(attempt, order, payment) ||
        !terminalCodes[attempt.status] || attempt.error_code !== terminalCodes[attempt.status])) return null;

    const refs = attempts.map(attempt => attempt.merchant_invoice_ref);
    const options = { replacements: { refs }, type: QueryTypes.SELECT, transaction, logging: false };
    const rows = await sequelize.query(`
        SELECT e.merchant_invoice_ref, e.event_digest, e.signed_status_code, e.status,
               e.provider_transaction_id, e.provider_order_id,
               a.result_code, EXISTS (SELECT 1 FROM gateway_reconciliation r
                   WHERE r.provider=e.provider AND r.environment=e.environment AND r.evidence_kind='payment'
                   AND r.event_digest=e.event_digest AND r.reason_code<>'UNMAPPED_PROVIDER_STATUS') AS conflict
        FROM gateway_payment_evidence e LEFT JOIN gateway_payment_recovery_audit a
            ON a.provider=e.provider AND a.environment=e.environment AND a.event_digest=e.event_digest
            AND a.status='settled' AND CHAR_LENGTH(a.result_code)=64
        WHERE e.provider='payable' AND e.environment='sandbox' AND e.merchant_invoice_ref IN (:refs)
        ORDER BY e.id ${lock ? 'FOR UPDATE' : ''}`, options);
    const blocked = rows.some(row =>
        ['1', '9001'].includes(row.signed_status_code) || row.status === 'settled' || Number(row.conflict));

    const refunds = await sequelize.query('SELECT id FROM gateway_refunds WHERE attempt_id IN (:ids) LIMIT 1', {
        ...options, replacements: { ids: attempts.map(attempt => attempt.id) }
    });
    if (refunds.length) return null;

    const audits = new Map();
    for (const attempt of attempts) {
        const matches = rows.filter(row => row.merchant_invoice_ref === attempt.merchant_invoice_ref &&
            row.signed_status_code === '2' && row.result_code &&
            row.provider_order_id === attempt.provider_order_id &&
            row.provider_transaction_id === attempt.provider_transaction_id);
        if (matches.length !== 1) return null;
        audits.set(String(attempt.id), matches[0]);
    }
    return { audits, blocked };
}

const cents = value => /^0+(\.0{1,2})?$/.test(value) ? 0n : amountMinorUnits(String(value));
const money = value => Number(value).toFixed(2);

async function checkoutTermsMatch({ models, order, transaction }) {
    const { createCustomerPricingService } = require('./customerPricingService');
    const { getActiveCampaigns, campaignTargetsItem, calculateDiscount } = require('./discountCampaignService');
    const { calculateDeliveryCharge } = require('./prepaidDeliveryPricingService');
    const { loadValidPromotion, calculatePromotionDiscount } = require('./promotionService');
    const { ItemPrice, ItemPaymentPrice, Item, ItemVariant, OrderItem, OrderAddress, OrderPromotion, DeliveryArea, DeliveryDistrict } = models;
    const redemptions = await OrderPromotion.findAll({ where: { order_id: order.id }, limit: 2, transaction });
    if (redemptions.length > 1) return false;
    const items = await OrderItem.findAll({ where: { order_id: order.id }, order: [['variant_id', 'ASC']], transaction });
    if (!items.length || cents(order.tax_amount) !== 0n) return false;
    const address = await OrderAddress.findOne({ where: { order_id: order.id, address_type: 'shipping' }, transaction });
    if (!address?.area_id || !address.district_id) return false;
    const [area, district] = await Promise.all([
        DeliveryArea.findOne({ where: { id: address.area_id, district_id: address.district_id, status: 1 }, transaction }),
        DeliveryDistrict.findOne({ where: { id: address.district_id, status: 1 }, transaction })
    ]);
    if (!area || !district) return false;

    const pricing = createCustomerPricingService({
        ItemPrice, ItemPaymentPrice, Op, getActiveCampaigns, campaignTargetsItem, calculateDiscount,
        methodEnabled: method => method === 'card'
    });
    const now = new Date();
    const campaigns = await getActiveCampaigns(now, transaction);
    let weight = 0;
    let subtotal = 0n;
    let discounts = 0n;
    const promotionItems = [];
    const { orderHasCombos, prepareComboCheckout } = require('./comboCheckout');
    const comboItemIds = new Set();
    if (await orderHasCombos(models, order.id, transaction)) {
        const groups = await models.ComboOrderLine.findAll({ where: { order_id: order.id }, transaction });
        const frozen = [];
        for (const group of groups) {
            const components = await models.ComboOrderComponent.findAll({
                where: { order_combo_line_id: group.id }, transaction
            });
            const selections = components.map(component => {
                comboItemIds.add(String(component.order_item_id));
                return { component_id: String(component.component_reference), variant_id: String(component.snapshot.variant_id) };
            });
            frozen.push({ offerId: String(group.combo_reference), key: group.configuration_key,
                revision: group.revision, quantity: group.quantity, selections });
        }
        let current;
        try {
            current = await prepareComboCheckout(models, frozen, transaction);
        } catch (error) {
            if (error.statusCode === 409) return false;
            throw error;
        }
        for (const [index, group] of groups.entries()) {
            const previous = group.snapshot;
            const next = current.groups[index];
            if (next.unit_price !== previous.unit_price || next.line_total !== previous.line_total ||
                next.shipment_weight_mg !== previous.shipment_weight_mg) return false;
            subtotal += cents(next.line_total);
        }
        weight = current.weight;
    }
    for (const line of items) {
        if (comboItemIds.has(String(line.id))) continue;
        const item = await Item.findByPk(line.item_id, { transaction });
        const variant = await ItemVariant.findByPk(line.variant_id, { transaction });
        const quantity = Number(line.quantity);
        if (!item?.is_active || !variant?.is_active || String(variant.item_id) !== String(item.id) ||
            !Number.isSafeInteger(quantity) || quantity <= 0) return false;
        const shippingWeight = parseWeight(item.shipping_weight, item.shipping_weight_unit);
        if (!shippingWeight) return false;
        const current = await pricing.resolveVariantPrice({ item, variant, paymentMethod: 'card', now, transaction, campaigns });
        const unit = cents(money(current.original_price));
        const discount = cents(money(current.discount_amount * quantity));
        if (unit !== cents(line.unit_price) || discount !== cents(line.discount_amount) ||
            cents(money(current.final_price * quantity)) !== cents(line.line_total)) return false;
        subtotal += unit * BigInt(quantity);
        discounts += discount;
        promotionItems.push({ item, quantity, unitPrice: current.original_price, unitDiscount: current.discount_amount,
            discountCampaign: current.campaign });
        weight = addLineWeight(weight, shippingWeight.milligrams, quantity);
    }
    const [redemption] = redemptions;
    if (redemption) {
        if (order.customer_id == null || String(redemption.customer_id) !== String(order.customer_id)) return false;
        try {
            const promotion = await loadValidPromotion({ code: redemption.promotion_code,
                customerId: order.customer_id, existingOrderId: order.id, transaction });
            if (String(promotion.id) !== String(redemption.promotion_id)) return false;
            const discount = cents(money(calculatePromotionDiscount(promotion, promotionItems).discount_amount));
            if (discount !== cents(redemption.discount_amount)) return false;
            discounts += discount;
        } catch (error) {
            if (error.statusCode != null) return false;
            throw error;
        }
    }
    const delivery = await calculateDeliveryCharge({
        paymentMethod: 'card', area, district, totalWeightMilligrams: weight, transaction
    });
    const shipping = cents(money(delivery.deliveryCharge));
    return subtotal === cents(order.subtotal) && discounts === cents(order.discount_amount) &&
        shipping === cents(order.shipping_amount) &&
        cents(money(delivery.normalDeliveryCharge)) === cents(order.normal_delivery_amount) &&
        cents(money(delivery.additionalShippingAmount)) === cents(order.additional_shipping_amount) &&
        subtotal - discounts + shipping === cents(order.total_amount);
}

module.exports = { isolatedReplacementEnabled, readTerminalHistory, matchesSyntheticAttempt, checkoutTermsMatch };
