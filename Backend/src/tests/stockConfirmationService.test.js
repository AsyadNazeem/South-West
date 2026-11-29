'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

function setup(overrides = {}) {
    const settings = {
        enabled: true,
        threshold: 50000,
        primary_phone: '0771234567',
        primary_whatsapp: true,
        secondary_phone: null,
        secondary_whatsapp: false,
        ...overrides
    };

    const service = proxyquire(
        '../services/stockConfirmationService',
        {
            '../models': {
                StockConfirmationSetting: {
                    async findByPk(id) {
                        assert.equal(id, 1);
                        return settings;
                    }
                }
            }
        }
    );

    return { service, settings };
}

function item(price, quantity = 1) {
    return {
        item_id: 1,
        variant_id: 10,
        item_name: 'Test Product',
        variant_name: 'Default',
        quantity,
        unit_price: price
    };
}

for (const [price, required] of [
    [49999, false],
    [50000, false],
    [50001, true]
]) {
    test(`Stock confirmation threshold: ${price}`, async () => {
        const { service } = setup();

        const policy = await service.buildStockConfirmation([
            item(price)
        ]);

        assert.equal(policy.required, required);
        assert.equal(Boolean(policy.confirmation_key), required);
    });
}

test('Cart total does not trigger unit price threshold', async () => {
    const { service } = setup();

    const policy = await service.buildStockConfirmation([
        item(30000, 3)
    ]);

    assert.equal(policy.required, false);
});

test('Admin threshold changes are respected', async () => {
    const { service, settings } = setup();

    settings.threshold = 75000;

    const policy = await service.buildStockConfirmation([
        item(60000)
    ]);

    assert.equal(policy.required, false);
});

test('Disabled feature does not require confirmation', async () => {
    const { service } = setup({ enabled: false });

    const policy = await service.requireStockConfirmation([
        item(100000)
    ]);

    assert.equal(policy.required, false);
});

test('Missing acknowledgement is rejected', async () => {
    const { service } = setup();

    await assert.rejects(
        service.requireStockConfirmation([item(60000)]),
        {
            statusCode: 409,
            code: 'STOCK_CONFIRMATION_REQUIRED'
        }
    );
});

test('Valid acknowledgement is accepted', async () => {
    const { service } = setup();
    const items = [item(60000)];

    const policy = await service.buildStockConfirmation(items);

    const result = await service.requireStockConfirmation(
        items,
        {
            acknowledged: true,
            confirmation_key: policy.confirmation_key
        }
    );

    assert.equal(result.required, true);
});

test('Invalid confirmation key is rejected', async () => {
    const { service } = setup();

    await assert.rejects(
        service.requireStockConfirmation(
            [item(60000)],
            {
                acknowledged: true,
                confirmation_key: 'invalid-key'
            }
        ),
        {
            statusCode: 409,
            code: 'STOCK_CONFIRMATION_REQUIRED'
        }
    );
});

test('Price changes invalidate previous acknowledgement', async () => {
    const { service } = setup();

    const policy = await service.buildStockConfirmation([
        item(60000)
    ]);

    await assert.rejects(
        service.requireStockConfirmation(
            [item(65000)],
            {
                acknowledged: true,
                confirmation_key: policy.confirmation_key
            }
        ),
        {
            statusCode: 409,
            code: 'STOCK_CONFIRMATION_REQUIRED'
        }
    );
});

test('Settings changes invalidate previous acknowledgement', async () => {
    const { service, settings } = setup();
    const items = [item(80000)];

    const policy = await service.buildStockConfirmation(items);

    settings.threshold = 70000;

    await assert.rejects(
        service.requireStockConfirmation(
            items,
            {
                acknowledged: true,
                confirmation_key: policy.confirmation_key
            }
        ),
        {
            statusCode: 409,
            code: 'STOCK_CONFIRMATION_REQUIRED'
        }
    );
});
