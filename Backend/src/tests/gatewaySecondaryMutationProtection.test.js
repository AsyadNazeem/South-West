'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

const controllers = {
    orderAddressController: [
        'createOrderAddress',
        'updateOrderAddress',
        'deleteOrderAddress'
    ],
    orderPromotionController: [
        'createOrderPromotion',
        'updateOrderPromotion',
        'deleteOrderPromotion'
    ],
    deliveryStatusHistoryController: [
        'createDeliveryStatusHistory',
        'updateDeliveryStatusHistory',
        'deleteDeliveryStatusHistory'
    ],
    paymentController: [
        'createPayment',
        'updatePayment'
    ]
};

function loadController(name) {
    const filename = path.join(
        root, 'controllers', `${name}.js`
    );

    const source = fs.readFileSync(filename, 'utf8');

    const module = { exports: {} };

    const forbidden = new Proxy(function () {}, {
        get() {
            throw new Error('Unexpected dependency access');
        },
        apply() {
            throw new Error('Unexpected dependency call');
        }
    });

    const dependencies = new Proxy({}, {
        get() {
            return forbidden;
        }
    });

    vm.runInNewContext(source, {
        module,
        exports: module.exports,
        require: () => dependencies,
        console,
        Buffer,
        process: { env: {} }
    }, { filename });

    return module.exports;
}

for (const [controller, handlers] of Object.entries(controllers)) {
    for (const handler of handlers) {
        test(`${controller}.${handler} rejects direct mutation`, async () => {
            const exported = loadController(controller);

            let status;
            let body;

            const res = {
                status(value) {
                    status = value;
                    return this;
                },
                json(value) {
                    body = value;
                    return this;
                }
            };

            assert.equal(typeof exported[handler], 'function');

            await exported[handler]({
                params: { id: '1' },
                body: {
                    order_id: '1',
                    payment_status: 'paid',
                    amount: '100.00'
                }
            }, res);

            assert.equal(status, 405);
            assert.match(body.message, /Direct mutation is disabled/);
        });
    }
}

for (const route of [
    'orderItemRoutes',
    'orderAddressRoutes',
    'orderPromotionRoutes',
    'deliveryStatusHistoryRoutes'
]) {
    test(`${route} remains read-only`, () => {
        const source = fs.readFileSync(
            path.join(root, 'routes', `${route}.js`),
            'utf8'
        );

        assert.doesNotMatch(
            source,
            /\brouter\s*\.\s*(post|put|patch|delete|all)\s*\(/
        );

        assert.match(source, /router\.get\s*\(/);
    });
}
