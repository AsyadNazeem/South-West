'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();
const { Op } = require('sequelize');

function response() {
    return {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
}

function variant(id, itemId, name) {
    return {
        id,
        item_id: itemId,
        variant_sku: `SWV-${itemId}-${id}`,
        item: {
            id: itemId,
            item_code: `ITEM-${itemId}`,
            item_name: name
        },
        toJSON() {
            return {
                id: this.id,
                item_id: this.item_id,
                variant_sku: this.variant_sku,
                item: this.item
            };
        }
    };
}

function loadController({
    total = 5,
    products = [{ item_id: 4 }, { item_id: 7 }],
    variants = [
        variant(21, 7, 'Office Desk'),
        variant(13, 4, 'Desk'),
        variant(12, 4, 'Desk'),
        variant(11, 4, 'Desk')
    ]
} = {}) {
    const calls = {
        count: [],
        findAll: []
    };

    const controller = proxyquire(
        '../controllers/itemVariantController',
        {
            '../models': {
                sequelize: {},
                Item: {},
                ItemVariant: {
                    async count(options) {
                        calls.count.push(options);
                        return total;
                    },
                    async findAll(options) {
                        calls.findAll.push(options);
                        return options.group
                            ? products
                            : variants;
                    }
                },
                ItemColor: {},
                ItemVariantColor: {},
                ItemPaymentPrice: {}
            },
            '../services/auditLogService': {
                recordAuditLog: async () => {}
            }
        }
    );

    return { controller, calls };
}

test('admin item variants paginate distinct parent products', async () => {
    const { controller, calls } = loadController();
    const res = response();

    await controller.getAdminItemVariants({
        query: { page: '2', pageSize: '2' }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(calls.count.length, 1);
    assert.equal(calls.count[0].distinct, true);
    assert.equal(calls.count[0].col, 'item_id');

    assert.equal(calls.findAll.length, 2);

    const grouped = calls.findAll[0];
    const details = calls.findAll[1];

    assert.equal(grouped.limit, 2);
    assert.equal(grouped.offset, 2);
    assert.deepEqual(grouped.group, [
        'ItemVariant.item_id'
    ]);

    assert.equal(details.limit, undefined);
    assert.equal(details.offset, undefined);

    assert.deepEqual(res.body.pagination, {
        page: 2,
        pageSize: 2,
        total: 5,
        totalPages: 3
    });

    // Two products may contain more than two variants.
    assert.equal(res.body.data.length, 4);

    // Preserve product order and complete variant groups.
    assert.deepEqual(
        res.body.data.map(row => row.item_id),
        [4, 4, 4, 7]
    );

    assert.deepEqual(
        res.body.data.map(row => row.id),
        [13, 12, 11, 21]
    );
});

test('product pagination retains search and filters', async () => {
    const { controller, calls } = loadController();
    const res = response();

    await controller.getAdminItemVariants({
        query: {
            page: '2',
            pageSize: '2',
            search: ' desk ',
            status: 'active',
            default: 'default'
        }
    }, res);

    assert.equal(res.statusCode, 200);

    const where = calls.count[0].where;

    assert.equal(where.is_active, true);
    assert.equal(where.is_default, true);
    assert.equal(where[Op.or].length, 5);

    assert.deepEqual(
        where[Op.or][4],
        { '$item.item_name$': { [Op.like]: '%desk%' } }
    );

    assert.deepEqual(calls.findAll[0].where, where);

    const details = calls.findAll[1];

    assert.deepEqual(details.where[Op.and][0], where);
    assert.deepEqual(
        details.where[Op.and][1],
        { item_id: { [Op.in]: [4, 7] } }
    );

    assert.equal(details.include[0].as, 'item');
    assert.equal(details.include[0].required, true);
});

test('product pagination supports oldest sorting and inactive filters', async () => {
    const { controller, calls } = loadController();
    const res = response();

    await controller.getAdminItemVariants({
        query: {
            sortOrder: 'oldest',
            status: 'inactive',
            default: 'non_default'
        }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(calls.count[0].where.is_active, false);
    assert.equal(calls.count[0].where.is_default, false);

    const grouped = calls.findAll[0];

    assert.equal(grouped.order[0][0].fn, 'MIN');
    assert.equal(grouped.order[0][1], 'ASC');
    assert.deepEqual(grouped.order[1], ['item_id', 'ASC']);

    assert.deepEqual(calls.findAll[1].order, [
        ['created_at', 'ASC'],
        ['id', 'ASC']
    ]);
});

test('product pagination defaults to newest sorting', async () => {
    const { controller, calls } = loadController();
    const res = response();

    await controller.getAdminItemVariants({
        query: {}
    }, res);

    assert.equal(res.statusCode, 200);

    const grouped = calls.findAll[0];

    assert.equal(grouped.order[0][0].fn, 'MAX');
    assert.equal(grouped.order[0][1], 'DESC');
    assert.deepEqual(grouped.order[1], ['item_id', 'DESC']);

    assert.deepEqual(calls.findAll[1].order, [
        ['created_at', 'DESC'],
        ['id', 'DESC']
    ]);
});

test('product pagination handles empty results', async () => {
    const { controller, calls } = loadController({
        total: 0,
        products: [],
        variants: []
    });

    const res = response();

    await controller.getAdminItemVariants({
        query: {}
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(calls.findAll.length, 1);
    assert.deepEqual(res.body.data, []);

    assert.deepEqual(res.body.pagination, {
        page: 1,
        pageSize: 25,
        total: 0,
        totalPages: 0
    });
});

test('product pagination enforces page size limits', async () => {
    const { controller, calls } = loadController();
    const res = response();

    await controller.getAdminItemVariants({
        query: { page: '-1', pageSize: '500' }
    }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(calls.findAll[0].limit, 100);
    assert.equal(calls.findAll[0].offset, 0);
    assert.equal(res.body.pagination.page, 1);
    assert.equal(res.body.pagination.pageSize, 100);
});
