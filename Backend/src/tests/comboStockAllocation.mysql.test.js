'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Sequelize, DataTypes, Transaction } = require('sequelize');
const packagingWeight = require('../migrations/20261217165000-add-combo-packaging-weight');
const variantImage = require('../migrations/20261217163000-add-combo-variant-image');
const homepagePlacement = require('../migrations/20261217162000-add-combo-homepage-placement');
const migration = require('../migrations/20261217150000-create-combo-offers');
const { createComboStockAllocationService } = require('../services/comboStockAllocation');
const { readOnlineAvailability, readStockAvailability } = require('../services/stockAvailability');

const socket = process.env.COMBO_TEST_SOCKET;
const modelNames = ['ComboOffer', 'ComboOfferItem', 'ComboOfferImage', 'ComboOfferItemVariant',
    'ComboStockAllocation', 'ComboStockAllocationEvent', 'InventoryStock', 'InventoryLocation', 'Item', 'ItemVariant', 'User'];

async function connect(database, prefix) {
    assert.match(socket, /^\/(?:private\/)?tmp\/sw-combo-db\.[A-Za-z0-9]+\/mysql\.sock$/);
    assert.match(database, new RegExp(`^sw_combo_${prefix}_[0-9a-f]{16}$`));
    const sequelize = new Sequelize(database, 'root', '', {
        dialect: 'mysql', dialectOptions: { socketPath: socket }, logging: false
    });
    try {
        const [[identity]] = await sequelize.query(
            'SELECT DATABASE() AS db, @@GLOBAL.skip_networking AS localOnly, @@GLOBAL.socket AS socket, VERSION() AS version'
        );
        assert.equal(identity.db, database);
        assert.equal(Number(identity.localOnly), 1);
        assert.equal(identity.socket.replace(/^\/private/, ''), socket.replace(/^\/private/, ''));
        const models = { sequelize };
        for (const name of modelNames) models[name] = require(`../models/${name}`)(sequelize, DataTypes);
        for (const name of modelNames.filter(name => name.startsWith('Combo'))) models[name].associate(models);
        models.InventoryStock.associate(models);
        return { sequelize, models, version: identity.version };
    } catch (error) {
        await sequelize.close();
        throw error;
    }
}

async function legacyFixture(sequelize) {
    for (const sql of [
        'CREATE TABLE users (id BIGINT UNSIGNED PRIMARY KEY) ENGINE=InnoDB',
        'CREATE TABLE items (id BIGINT UNSIGNED PRIMARY KEY, is_active BOOLEAN NOT NULL) ENGINE=InnoDB',
        `CREATE TABLE item_variants (
            id BIGINT UNSIGNED PRIMARY KEY, item_id BIGINT UNSIGNED NOT NULL, is_active BOOLEAN NOT NULL,
            FOREIGN KEY (item_id) REFERENCES items(id) ON UPDATE CASCADE ON DELETE CASCADE
        ) ENGINE=InnoDB`,
        `CREATE TABLE inventory_locations (
            id BIGINT UNSIGNED PRIMARY KEY, location_type ENUM('store','warehouse','online','service') NOT NULL,
            is_active BOOLEAN NOT NULL
        ) ENGINE=InnoDB`,
        `CREATE TABLE inventory_stock (
            id BIGINT UNSIGNED PRIMARY KEY, item_id BIGINT UNSIGNED NOT NULL, variant_id BIGINT UNSIGNED NULL,
            location_id BIGINT UNSIGNED NOT NULL, quantity_on_hand DECIMAL(15,3) NOT NULL,
            quantity_reserved DECIMAL(15,3) NOT NULL, is_active BOOLEAN NOT NULL,
            reorder_level DECIMAL(15,3) NOT NULL DEFAULT 0, reorder_quantity DECIMAL(15,3) NOT NULL DEFAULT 0,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (variant_id,location_id), FOREIGN KEY (item_id) REFERENCES items(id),
            FOREIGN KEY (variant_id) REFERENCES item_variants(id) ON UPDATE CASCADE,
            FOREIGN KEY (location_id) REFERENCES inventory_locations(id)
        ) ENGINE=InnoDB`,
        'INSERT INTO users VALUES (1)',
        'INSERT INTO items VALUES (1,1),(2,1),(3,1),(4,1),(5,1),(6,1)',
        'INSERT INTO item_variants VALUES (11,1,1),(12,1,0),(21,2,1),(31,3,1)',
        "INSERT INTO inventory_locations VALUES (1,'online',1),(2,'online',1),(3,'store',1),(4,'online',0)",
        `INSERT INTO inventory_stock (id,item_id,variant_id,location_id,quantity_on_hand,quantity_reserved,is_active) VALUES
            (101,1,11,1,50,5,1),(102,2,21,1,30,0,1),
            (103,1,11,2,20,0,1),(104,2,21,2,20,0,1),
            (105,1,11,3,10,0,1),(106,1,12,1,10,0,1),
            (107,1,11,4,10,0,1),(108,3,31,1,10,0,1),
            (109,1,NULL,1,6.250,0.125,1)`
    ]) await sequelize.query(sql);
}

async function createOffer(models, sku) {
    const offer = await models.ComboOffer.create({ sku, slug: sku.toLowerCase(), name: sku, base_price: '6000.00' });
    const variants = [];
    for (const [position, variant] of [[1, 11], [2, 21]]) {
        const component = await models.ComboOfferItem.create({ combo_offer_id: offer.id, item_id: position, position });
        variants.push(await models.ComboOfferItemVariant.create({
            combo_offer_id: offer.id, combo_offer_item_id: component.id, item_id: position, variant_id: variant
        }));
    }
    await models.ComboOfferImage.create({ combo_offer_id: offer.id, position: 0, storage_key: `${sku}/cover.jpg` });
    return { offer, variants };
}

function input(combo, component, stockId, quantity, operationKey) {
    return { comboOfferId: combo.offer.id, eligibleVariantId: combo.variants[component].id,
        stockId, quantity, operationKey, actorId: 1 };
}

test('combo schema and allocation on disposable MySQL', { skip: !socket }, async t => {
    const { sequelize, models, version } = await connect(process.env.COMBO_TEST_DATABASE, 'test');
    t.after(() => sequelize.close());
    t.diagnostic(`MySQL ${version}, socket-only disposable database`);
    const queryInterface = sequelize.getQueryInterface();
    await legacyFixture(sequelize);
    await sequelize.query('CREATE TABLE item_images (id BIGINT UNSIGNED PRIMARY KEY) ENGINE=InnoDB');
    const [legacyStock] = await sequelize.query('SELECT * FROM inventory_stock ORDER BY id');

    await t.test('migration up, empty rollback, reapply, and legacy stock preservation', async () => {
        await migration.up(queryInterface);
        await homepagePlacement.up(queryInterface);
        await variantImage.up(queryInterface);
        await packagingWeight.up(queryInterface);
        assert.equal((await models.ComboOffer.findAll()).length, 0);
        await packagingWeight.down(queryInterface);
        await variantImage.down(queryInterface);
        await homepagePlacement.down(queryInterface);
        await migration.down(queryInterface);
        assert.ok(!(await queryInterface.showAllTables()).includes('combo_offers'));
        assert.deepEqual((await sequelize.query('SELECT * FROM inventory_stock ORDER BY id'))[0], legacyStock);
        const stockBeforeMigration = await models.InventoryStock.findByPk(101);
        assert.equal((await readStockAvailability(models, [stockBeforeMigration]))[0].available, 45000n);
        await migration.up(queryInterface);
        await homepagePlacement.up(queryInterface);
        await variantImage.up(queryInterface);
        await packagingWeight.up(queryInterface);
        const legacy = await models.InventoryStock.findByPk(109, {
            attributes: ['id', 'quantity_on_hand', 'quantity_reserved']
        });
        const [balance] = await readStockAvailability(models, [legacy]);
        assert.equal(balance.available, 6125n);
    });

    const a = await createOffer(models, 'A');
    const b = await createOffer(models, 'B');
    const service = createComboStockAllocationService(models);
    await t.test('ownership, duplicates, quantity, price, offer size and activation constraints', async () => {
        const component = { combo_offer_id: a.offer.id, item_id: 3, position: 3 };
        await assert.rejects(models.ComboOfferItem.create({ ...component, item_id: 999 }));
        await assert.rejects(models.ComboOfferItem.create({ ...component, item_id: 1 }));
        await assert.rejects(models.ComboOfferItem.create({ ...component, position: 2 }));
        await assert.rejects(models.ComboOfferItem.create({ ...component, units_per_combo: 2 }));
        const variant = { ...a.variants[0].get({ plain: true }) };
        delete variant.id;
        await assert.rejects(models.ComboOfferItemVariant.create(variant));
        await assert.rejects(models.ComboOfferItemVariant.create({ ...variant, variant_id: 31 }));
        await assert.rejects(models.ComboOfferItemVariant.create({ ...variant, variant_id: 12, price_addition: '-0.01' }));
        await assert.rejects(models.ComboOfferItemVariant.create({ ...variant, combo_offer_id: b.offer.id, variant_id: 12 }));
        const revision = (await models.ComboOffer.findByPk(a.offer.id)).revision;
        const inactive = await models.ComboOfferItemVariant.create({ ...variant, variant_id: 12 });
        assert.equal((await models.ComboOffer.findByPk(a.offer.id)).revision, revision + 1);
        await assert.rejects(service.allocate({ ...input(a, 0, 106, 1, 'inactive-variant'), eligibleVariantId: inactive.id }),
            { code: 'INELIGIBLE_COMBO_STOCK' });
        const draft = await models.ComboOffer.create({ sku: 'D', slug: 'd', name: 'Draft', base_price: 100 });
        await assert.rejects(draft.update({ status: 'active' }), /eligible components and a cover/);
        for (let i = 1; i <= 5; i++) {
            await models.ComboOfferItem.create({ combo_offer_id: draft.id, item_id: i, position: i });
        }
        await assert.rejects(models.ComboOfferItem.create({ combo_offer_id: draft.id, item_id: 6, position: 6 }));
        await a.offer.update({ status: 'active' });
        assert.equal((await models.ComboOffer.findByPk(a.offer.id)).revision, revision + 2);
        await assert.rejects(a.variants[0].update({ is_enabled: false }), /Edit combo contents/);
        await b.offer.update({ status: 'active' });
    });

    await t.test('reservation-aware allocations, retries, conflicting keys, release, and physical stock', async () => {
        const first = input(a, 0, 101, 20, 'allocate-A');
        assert.equal((await service.allocate(first)).replayed, false);
        assert.equal((await service.allocate(first)).replayed, true);
        await assert.rejects(service.allocate({ ...first, quantity: 19 }), { code: 'ALLOCATION_KEY_CONFLICT' });
        await assert.rejects(service.allocate(input(a, 1, 102, 20, 'allocate-A')), { code: 'ALLOCATION_KEY_CONFLICT' });
        await assert.rejects(service.allocate(input(b, 0, 101, 26, 'too-much')), { code: 'INSUFFICIENT_COMBO_STOCK' });
        await service.allocate(input(b, 0, 101, 10, 'allocate-B'));
        await service.increase(input(a, 0, 101, 3, 'increase-A'));
        await service.decrease(input(a, 0, 101, 3, 'decrease-A'));
        const stock = await models.InventoryStock.findByPk(101, {
            attributes: ['id', 'quantity_on_hand', 'quantity_reserved']
        });
        assert.equal((await readStockAvailability(models, [stock]))[0].available, 15000n);
        const online = await readOnlineAvailability(models, [11, 21], { locationIds: [1, 4] });
        assert.deepEqual(online.map(row => [Number(row.stock.variant_id), row.available]), [[11, 15000n], [21, 30000n]]);
        assert.equal(stock.quantity_on_hand, '50.000');
        assert.equal(stock.quantity_reserved, '5.000');
        await service.release(input(b, 0, 101, undefined, 'release-B'));
        assert.ok((await service.release(input(b, 0, 101, undefined, 'release-B'))).replayed);
        assert.equal((await readStockAvailability(models, [stock]))[0].available, 25000n);
        const [balance] = await service.readBalances(a.offer.id);
        const events = await service.readHistory(balance.id);
        assert.deepEqual(events.map(event => event.event_type), ['allocate', 'increase', 'decrease']);
        await assert.rejects(events[0].update({ reason: 'rewrite' }), /append-only/);
        await assert.rejects(events[0].destroy(), /append-only/);
    });

    await t.test('invalid units and ineligible variants, locations, or cross-product stock', async () => {
        for (const n of [-1, 0, 1.5, '1.50']) {
            await assert.rejects(service.allocate(input(a, 0, 103, n, 'invalid')), { code: 'INVALID_ALLOCATION_INPUT' });
        }
        for (const stockId of [102, 105, 106, 107]) {
            await assert.rejects(service.allocate(input(a, 0, stockId, 1, 'ineligible')), { code: 'INELIGIBLE_COMBO_STOCK' });
        }
        await assert.rejects(service.decrease(input(a, 0, 101, 21, 'too-large-decrease')), { code: 'INSUFFICIENT_ALLOCATION' });
    });

    await t.test('event failure rolls back both new and updated balances', async () => {
        const originalCreate = models.ComboStockAllocationEvent.create;
        models.ComboStockAllocationEvent.create = async () => { throw new Error('simulated event failure'); };
        try {
            await assert.rejects(service.allocate(input(a, 1, 102, 12, 'rollback-new')), /simulated event failure/);
            await assert.rejects(service.increase(input(a, 0, 101, 1, 'rollback-update')), /simulated event failure/);
        } finally {
            models.ComboStockAllocationEvent.create = originalCreate;
        }
        assert.deepEqual((await service.readBalances(a.offer.id)).map(row => row.available_quantity), ['20.000']);
    });

    await t.test('single-location complete combos and concurrent allocation requests', async () => {
        await service.allocate(input(a, 1, 102, 12, 'power-1'));
        await service.allocate(input(a, 0, 103, 5, 'bulb-2'));
        assert.equal((await service.configuredAvailability(a.offer.id, [11, 21])).available, 12);
        await service.allocate(input(a, 1, 104, 8, 'power-2'));
        assert.deepEqual(await service.configuredAvailability(a.offer.id, [11, 21]), {
            available: 17, locations: [{ locationId: '1', available: 12 }, { locationId: '2', available: 5 }]
        });
        assert.equal((await service.configuredAvailability(a.offer.id, [11, 31])).available, 0);
        const results = await Promise.allSettled([
            service.increase(input(b, 0, 101, 15, 'race-B')),
            service.increase(input(a, 0, 101, 15, 'race-A'))
        ]);
        assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
        assert.equal(results.find(result => result.status === 'rejected').reason.code, 'INSUFFICIENT_COMBO_STOCK');
    });

    await t.test('concurrent guarded stock adjustment and allocation share the physical row lock', async () => {
        const adjustment = sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.READ_COMMITTED }, async transaction => {
            const stock = await models.InventoryStock.findByPk(104, {
                attributes: ['id', 'quantity_on_hand', 'quantity_reserved'], lock: transaction.LOCK.UPDATE, transaction
            });
            const [balance] = await readStockAvailability(models, [stock], transaction);
            if (balance.available < 7000n) throw Object.assign(new Error('stock allocated'), { code: 'ADJUSTMENT_BLOCKED' });
            await stock.update({ quantity_on_hand: '13.000' }, { transaction });
        });
        const results = await Promise.allSettled([adjustment, service.increase(input(a, 1, 104, 7, 'adjust-race'))]);
        assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
        assert.ok(['ADJUSTMENT_BLOCKED', 'INSUFFICIENT_COMBO_STOCK'].includes(
            results.find(result => result.status === 'rejected').reason.code));
        const [[row]] = await sequelize.query(`SELECT s.quantity_on_hand >= s.quantity_reserved + a.available_quantity AS valid
            FROM inventory_stock s JOIN combo_stock_allocations a ON a.stock_id = s.id WHERE s.id = 104`);
        assert.equal(Number(row.valid), 1);
    });

    await t.test('rollback refuses to destroy populated catalogue and allocation history', async () => {
        await assert.rejects(migration.down(queryInterface), /rollback refused/);
        assert.ok((await service.readBalances(a.offer.id)).length > 0);
    });

    await t.test('simultaneous retries on one stock row produce one event', async () => {
        const request = input(a, 0, 103, 1, 'same-key-race');
        const outcomes = await Promise.all([service.increase(request), service.increase(request)]);
        assert.equal(outcomes.filter(outcome => outcome.replayed).length, 1);
        assert.equal(String(outcomes[0].event.id), String(outcomes[1].event.id));
        assert.equal(await models.ComboStockAllocationEvent.count({ where: { operation_key: 'same-key-race' } }), 1);
    });
});

test('normal database identity blocks service writes and SQL positive balances', { skip: !socket }, async t => {
    const { sequelize, models } = await connect(process.env.COMBO_GUARD_DATABASE, 'guard');
    t.after(() => sequelize.close());
    await legacyFixture(sequelize);
    await sequelize.query('CREATE TABLE item_images (id BIGINT UNSIGNED PRIMARY KEY) ENGINE=InnoDB');
    await migration.up(sequelize.getQueryInterface());
    await homepagePlacement.up(sequelize.getQueryInterface());
    await variantImage.up(sequelize.getQueryInterface());
    await packagingWeight.up(sequelize.getQueryInterface());
    const a = await createOffer(models, 'A');
    const service = createComboStockAllocationService(models);
    await assert.rejects(service.allocate(input(a, 0, 101, 1, 'blocked')), { code: 'COMBO_ALLOCATION_DISABLED' });
    const row = { stock_id: 101, combo_offer_id: a.offer.id, combo_offer_item_variant_id: a.variants[0].id, variant_id: 11 };
    await assert.rejects(models.ComboStockAllocation.create({ ...row, available_quantity: 1 }), /allocation is disabled/);
    const zero = await models.ComboStockAllocation.create(row);
    await assert.rejects(zero.update({ available_quantity: 1 }), /allocation is disabled/);
});
