'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    getEligibleProductPage
} = require('../utils/storeProductListingQuery');

function setup({
    schemaCount = 3,
    schemaError,
    allocationMissing = false,
    listingError
} = {}) {
    const calls = [];

    const sequelize = {
        getDialect() {
            return 'mysql';
        },

        async query(sql, options) {
            calls.push({ sql, options });

            if (sql.includes('information_schema.TABLES')) {
                if (schemaError) throw schemaError;
                return [{ count: schemaCount }];
            }

            if (listingError) throw listingError;

            if (
                allocationMissing &&
                sql.includes('combo_stock_allocations')
            ) {
                const error = new Error('Missing allocation table');

                error.original = {
                    code: 'ER_NO_SUCH_TABLE',
                    sqlMessage:
                        "Table 'fixture.combo_stock_allocations' doesn't exist"
                };

                throw error;
            }

            return [];
        }
    };

    return {
        calls,
        options: {
            sequelize,
            seed: 'abcdef0123456789abcdef0123456789',
            limit: 20,
            now: new Date('2026-12-24T09:00:00Z'),
            campaigns: [],
            imageItemIds: [1, 2, 3]
        },
        schemaCalls: () => calls.filter(
            call => call.sql.includes('information_schema.TABLES')
        ),
        listingCalls: () => calls.filter(
            call => !call.sql.includes('information_schema.TABLES')
        )
    };
}

const ordinaryScenarios = [
    ['standard listing', {}],
    ['numbered Shop page', { catalogOffset: 0 }],
    ['price sorting', { sort: 'price_asc' }],
    ['top-rated listing', { sort: 'top_rated' }],
    ['Special Offers', { filters: { offers: true } }],
    ['explicitly disabled stock filter', {
        filters: { inStock: false }
    }]
];

for (const [name, overrides] of ordinaryScenarios) {
    test(`${name} skips stock schema verification`, async () => {
        const fixture = setup();

        await getEligibleProductPage({
            ...fixture.options,
            ...overrides
        });

        assert.equal(fixture.schemaCalls().length, 0);
        assert.equal(fixture.listingCalls().length, 1);

        assert.doesNotMatch(
            fixture.listingCalls()[0].sql,
            /combo_stock_allocations/
        );
    });
}

test('independent combo inventory retains stock verification', async () => {
    const fixture = setup({ schemaCount: 3 });

    await getEligibleProductPage({
        ...fixture.options,
        filters: { inStock: true }
    });

    assert.equal(fixture.schemaCalls().length, 1);
    assert.equal(fixture.listingCalls().length, 1);

    const sql = fixture.listingCalls()[0].sql;

    assert.match(sql, /inventory_stock/);
    assert.match(sql, /quantity_on_hand/);
    assert.match(sql, /quantity_reserved/);
    assert.match(sql, /location_type = 'online'/);
    assert.match(sql, /locations\.is_active = 1/);
    assert.doesNotMatch(sql, /combo_stock_allocations/);
});

test('legacy inventory retains allocation deductions', async () => {
    const fixture = setup({ schemaCount: 0 });

    await getEligibleProductPage({
        ...fixture.options,
        filters: { inStock: true }
    });

    assert.equal(fixture.schemaCalls().length, 1);
    assert.equal(fixture.listingCalls().length, 1);

    assert.match(
        fixture.listingCalls()[0].sql,
        /combo_stock_allocations/
    );

    assert.match(
        fixture.listingCalls()[0].sql,
        /SUM\(csa\.available_quantity\)/
    );
});

test('missing legacy allocation table retains existing fallback', async () => {
    const fixture = setup({
        schemaCount: 0,
        allocationMissing: true
    });

    await getEligibleProductPage({
        ...fixture.options,
        filters: { inStock: true }
    });

    assert.equal(fixture.schemaCalls().length, 1);
    assert.equal(fixture.listingCalls().length, 2);

    assert.match(
        fixture.listingCalls()[0].sql,
        /combo_stock_allocations/
    );

    assert.doesNotMatch(
        fixture.listingCalls()[1].sql,
        /combo_stock_allocations/
    );
});

test('incomplete independent inventory fails closed for stock filters', async () => {
    const fixture = setup({ schemaCount: 2 });

    await assert.rejects(
        getEligibleProductPage({
            ...fixture.options,
            filters: { inStock: true }
        }),
        /Independent combo inventory schema is incomplete/
    );

    assert.equal(fixture.schemaCalls().length, 1);
    assert.equal(fixture.listingCalls().length, 0);
});

test('ordinary listings do not depend on stock schema availability', async () => {
    const fixture = setup({
        schemaError: new Error('Schema verification unavailable')
    });

    assert.deepEqual(
        await getEligibleProductPage(fixture.options),
        []
    );

    assert.equal(fixture.schemaCalls().length, 0);
    assert.equal(fixture.listingCalls().length, 1);
});

test('stock-filtered listings propagate schema failures', async () => {
    const fixture = setup({
        schemaError: new Error('Schema verification unavailable')
    });

    await assert.rejects(
        getEligibleProductPage({
            ...fixture.options,
            filters: { inStock: true }
        }),
        /Schema verification unavailable/
    );

    assert.equal(fixture.listingCalls().length, 0);
});

test('unexpected listing errors are not swallowed', async () => {
    const fixture = setup({
        schemaCount: 0,
        listingError: new Error('Unexpected database failure')
    });

    await assert.rejects(
        getEligibleProductPage({
            ...fixture.options,
            filters: { inStock: true }
        }),
        /Unexpected database failure/
    );

    assert.equal(fixture.listingCalls().length, 1);
});

test('empty ordinary listing scope performs no database queries', async () => {
    const fixture = setup();

    assert.deepEqual(
        await getEligibleProductPage({
            ...fixture.options,
            imageItemIds: []
        }),
        []
    );

    assert.equal(fixture.calls.length, 0);
});

test('stock schema is not persistently cached', async () => {
    const fixture = setup();

    const options = {
        ...fixture.options,
        filters: { inStock: true }
    };

    await getEligibleProductPage(options);
    await getEligibleProductPage(options);

    assert.equal(fixture.schemaCalls().length, 2);
    assert.equal(fixture.listingCalls().length, 2);
});
