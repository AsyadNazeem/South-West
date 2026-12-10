'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Sequelize, DataTypes } = require('sequelize');

test('gateway application uses valid model attributes', async () => {
    // Define actual application models without connecting
    // to any database or loading application credentials.
    const db = new Sequelize(
        'unused_gateway_test',
        'unused',
        'unused',
        {
            dialect: 'mysql',
            logging: false
        }
    );

    try {
        const expected = {
            Order: [
                'id', 'customer_id', 'customer_email',
                'order_number', 'order_type', 'status',
                'payment_status', 'total_amount'
            ],
            Payment: [
                'id', 'order_id', 'payment_method',
                'payment_status', 'amount'
            ],
            OrderAddress: [
                'order_id', 'address_type', 'recipient_name',
                'phone', 'address_line_1', 'city',
                'country', 'postal_code'
            ],
            GuestCheckoutSession: [
                'id', 'token_hash', 'expires_at',
                'consumed_at'
            ],
            GuestCheckoutIdempotency: [
                'guest_checkout_session_id', 'order_id'
            ],
            GatewayPaymentAttempt: [
                'order_id', 'payment_id', 'provider',
                'environment', 'status'
            ]
        };

        const models = {};

        for (const [name, fields] of Object.entries(expected)) {
            models[name] = require('../models/' + name)(
                db, DataTypes
            );

            const attributes = models[name].getAttributes();

            for (const field of fields) {
                assert.ok(
                    attributes[field],
                    `${name}.${field} is missing`
                );
            }
        }

        const payment = models.Payment.build({
            payment_reference: 'TEST-REFERENCE',
            order_id: '10',
            payment_method: 'card',
            payment_status: 'pending',
            amount: '10.00',
            created_at: new Date(),
            updated_at: new Date()
        });

        await payment.validate();

        assert.equal(payment.payment_status, 'pending');

        const order = models.Order.build({
            order_number: 'TEST-ORDER',
            order_date: new Date(),
            order_type: 'online',
            status: 'pending',
            payment_status: 'unpaid',
            total_amount: '10.00',
            created_at: new Date(),
            updated_at: new Date()
        });

        await order.validate();

        assert.equal(order.payment_status, 'unpaid');

        assert.equal(
            models.OrderAddress.getAttributes()
                .postal_code.allowNull,
            true
        );
    } finally {
        await db.close();
    }
});
