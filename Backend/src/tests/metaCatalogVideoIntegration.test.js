'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const transaction = { id: 'catalog-test-transaction' };

const items = [
    {
        id: 10,
        item_name: 'Samsung Monitor',
        description: 'Full HD Monitor',
        slug: 'samsung-monitor',
        public_id: '12345678-1234-1234-1234-123456789012',
        condition: 'new',
        is_active: true,
        brand_id: 1
    },
    {
        id: 20,
        item_name: 'Logitech Mouse',
        description: 'Wireless Mouse',
        slug: 'logitech-mouse',
        public_id: '22345678-1234-1234-1234-123456789012',
        condition: 'new',
        is_active: true,
        brand_id: null
    }
];

const variants = [
    { id: 101, item_id: 10, variant_sku: 'mon-101', variant_name: '27 Inch', is_active: true },
    { id: 102, item_id: 10, variant_sku: 'mon-102', variant_name: '32 Inch', is_active: true },
    { id: 201, item_id: 20, variant_sku: 'mou-201', variant_name: 'Black', is_active: true }
];

const videoUrl =
    'https://api.southwest.lk/uploads/items/videos/12345678-1234-1234-1234-123456789012.webm';

const calls = {
    videoQuery: null,
    transactionOptions: null
};

const db = {
    sequelize: {
        transaction: async (options, callback) => {
            calls.transactionOptions = options;
            return callback(transaction);
        },
        query: async () => [
            { item_id: 10, variant_id: 101, available: 5 },
            { item_id: 10, variant_id: 102, available: 3 },
            { item_id: 20, variant_id: 201, available: 8 }
        ]
    },

    Item: { findAll: async () => items },
    ItemVariant: { findAll: async () => variants },
    Brand: { findAll: async () => [] },

    ItemImage: {
        findAll: async () => [
            { item_id: 10, file_path: 'items/images/monitor.jpg' },
            { item_id: 20, file_path: 'items/images/mouse.jpg' }
        ]
    },

    ItemVideo: {
        findAll: async options => {
            calls.videoQuery = options;

            return [{
                get(field) {
                    if (field === 'item_id') return 10;
                    if (field === 'url') return videoUrl;
                    return undefined;
                }
            }];
        }
    }
};

function mockModule(relativePath, exports) {
    const filename = require.resolve(relativePath);
    require.cache[filename] = {
        id: filename,
        filename,
        loaded: true,
        exports
    };
}

const { Op, QueryTypes } = require('sequelize');

mockModule('../models', db);

mockModule('../services/stockAvailability', {
    availableStockSql: () => '0',
    withStockAvailabilitySql: async query => query(false)
});

mockModule('../services/customerPricingService', {
    resolveCatalogOffers: async () => new Map([
        ['101', {
            original_price: 50000,
            final_price: 50000,
            currency: 'LKR',
            payment_method: 'cash'
        }],
        ['102', {
            original_price: 60000,
            final_price: 60000,
            currency: 'LKR',
            payment_method: 'cash'
        }],
        ['201', {
            original_price: 10000,
            final_price: 10000,
            currency: 'LKR',
            payment_method: 'cash'
        }]
    ])
});

mockModule('../services/discountCampaignService', {
    getActiveCampaigns: async () => []
});

mockModule('../utils/fileStorage', {
    isValidUploadedImagePath: async () => true
});

const { metaCatalog } = require('../services/metaCatalog');

test('metaCatalog maps one active item video to all its variants', async () => {
    const rows = await metaCatalog();

    assert.equal(rows.length, 3);
    assert.ok(rows.every(row => row.product));

    assert.equal(rows[0].product['video[0].url'], videoUrl);
    assert.equal(rows[1].product['video[0].url'], videoUrl);
    assert.equal(rows[2].product['video[0].url'], '');
});

test('metaCatalog queries only active videos using the catalogue transaction', async () => {
    await metaCatalog();

    assert.deepEqual(calls.videoQuery.where, { is_active: true });

    assert.deepEqual(calls.videoQuery.attributes, [
        'id',
        'item_id',
        'file_path',
        'storage_driver'
    ]);

    assert.equal(calls.videoQuery.transaction.id, transaction.id);
    assert.equal(calls.videoQuery.raw, undefined);
});

test('metaCatalog preserves its read-only repeatable-read transaction', async () => {
    await metaCatalog();

    assert.equal(calls.transactionOptions.readOnly, true);
    assert.equal(
        calls.transactionOptions.isolationLevel,
        'REPEATABLE READ'
    );
});
