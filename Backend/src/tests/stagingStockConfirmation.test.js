'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(
    path.resolve(
        __dirname,
        '../services/stockConfirmationService.js'
    ),
    'utf8'
);

function createService(staging, settings) {
    const context = {
        module: { exports: {} },

        require(name) {
            if (name === 'node:crypto') {
                return require(name);
            }

            if (name === '../models') {
                return {
                    StockConfirmationSetting: {
                        async findByPk(id) {
                            assert.equal(id, 1);
                            return settings;
                        }
                    }
                };
            }

            if (name === '../config/stagingEnvironment') {
                return {
                    requiresStagingProtection: () => staging
                };
            }

            throw new Error('UNEXPECTED_MODULE: ' + name);
        }
    };

    vm.runInNewContext(source, context);

    return context.module.exports;
}

const settings = Object.freeze({
    enabled: true,
    threshold: 50000,
    primary_phone: '0770000000',
    primary_whatsapp: true,
    secondary_phone: '0710000000',
    secondary_whatsapp: true
});

const items = [{
    item_id: 1,
    variant_id: 1,
    item_name: 'Test product',
    quantity: 1,
    unit_price: 100000
}];

test('staging suppresses enabled stock confirmation settings', async () => {
    const service = createService(true, settings);
    const result = await service.getStockConfirmationSettings();

    assert.equal(result.enabled, false);
    assert.equal(result.primary_phone, '');
    assert.equal(result.primary_whatsapp, false);
    assert.equal(result.secondary_phone, null);
    assert.equal(result.secondary_whatsapp, false);
});

test('staging rejects stock confirmation settings changes', () => {
    const service = createService(true, settings);

    assert.throws(
        () => service.validateSettings(settings),
        /cannot be changed in staging/
    );
});

test('staging does not generate stock confirmation requirements', async () => {
    const service = createService(true, settings);
    const result = await service.buildStockConfirmation(items);

    assert.equal(result.required, false);
    assert.equal(result.items.length, 0);
    assert.equal(result.confirmation_key, null);
});

test('staging checkout proceeds without stock confirmation', async () => {
    const service = createService(true, settings);

    const result = await service.requireStockConfirmation(
        items,
        null
    );

    assert.equal(result.required, false);
});

test('production preserves stock confirmation settings', async () => {
    const service = createService(false, settings);
    const result = await service.getStockConfirmationSettings();

    assert.equal(result.enabled, true);
    assert.equal(result.primary_phone, settings.primary_phone);
    assert.equal(result.primary_whatsapp, true);
});

test('production retains stock confirmation requirements', async () => {
    const service = createService(false, settings);
    const result = await service.buildStockConfirmation(items);

    assert.equal(result.required, true);
    assert.equal(result.items.length, 1);
    assert.match(result.confirmation_key, /^[a-f0-9]{64}$/);
});

test('production rejects missing stock confirmation', async () => {
    const service = createService(false, settings);

    await assert.rejects(
        () => service.requireStockConfirmation(items, null),
        error => error.code === 'STOCK_CONFIRMATION_REQUIRED'
    );
});

test('production accepts valid stock confirmation', async () => {
    const service = createService(false, settings);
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

test('missing stock settings fail safely', async () => {
    const service = createService(true, null);

    await assert.rejects(
        () => service.getStockConfirmationSettings(),
        /settings are missing/
    );
});
