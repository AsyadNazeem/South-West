'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { generateMetaCatalogCsv } = require('../services/metaCatalogCsv');
const {
    mediaFeedConfig, importMediaBaseline, updateMediaPolicy, mediaFeedStatus, publishMediaFeed
} = require('../services/metaCatalogMediaFeed');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const uuid = '12854b3a-001a-4ccc-8e5d-fa16aac89770';
const pilotIds = [48, 122, 211, 303, 367];
const managed = 'https://api.southwest.lk/uploads/meta-catalog/images/' + 'a'.repeat(64) + '.jpg';
const additional = 'https://api.southwest.lk/uploads/meta-catalog/images/' + 'b'.repeat(64) + '.jpg';

function fixtureProducts(count = 408) {
    return Array.from({ length: count }, (_, offset) => {
        const number = offset + 1;
        return {
            id: 'sw-v-' + number,
            title: 'Quoted, "product"', description: 'Line one\nLine two', availability: 'in stock', condition: 'new',
            price: '3200.00 LKR', link: 'https://southwest.lk/product/fixture-' + uuid + '?variant=' + number,
            image_link: pilotIds.includes(number)
                ? 'https://media.southwest.lk/images/sw-v-' + number + '-2ef9629b9921.jpg' : managed,
            additional_image_link: number === 123 ? additional : '',
            brand: 'Fixture', item_group_id: 'sw-p-' + uuid, sale_price: '', sale_price_effective_date: ''
        };
    });
}

const rowsFor = products => products.map(product => ({
    id: product.id, reasons: [], product: { ...product, image_link: managed, additional_image_link: product.id === 'sw-v-122' ? additional : product.additional_image_link }
}));

async function fixture(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sw-media-publish-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const feedDir = path.join(root, 'public-fixture');
    const stateRoot = path.join(root, 'state');
    await fs.mkdir(feedDir, { mode: 0o755 });
    await fs.mkdir(stateRoot, { mode: 0o700 });
    const destination = path.join(feedDir, 'meta-products.csv');
    const products = fixtureProducts();
    const baseline = Buffer.from(generateMetaCatalogCsv(products));
    await fs.writeFile(destination, baseline);
    const config = { enabled: true, destination, stateRoot, approvedBaseline: hash(baseline) };
    const managedPath = path.join(root, 'managed.csv');
    const managedBytes = Buffer.from(generateMetaCatalogCsv(rowsFor(products).map(row => row.product)));
    await fs.writeFile(managedPath, managedBytes);
    return { config, products, baseline, rows: rowsFor(products),
        load: (options = config) => importMediaBaseline({ ...options, enabled: false }, managedPath, hash(managedBytes)),
        publish: (options, args) => publishMediaFeed(options, {
            resolveImage: async url => ({ url }), ...args
        })
    };
}

test('disabled default and explicit baseline import are enforced with no feed writes', async t => {
    const f = await fixture(t);
    assert.equal(mediaFeedConfig({}).enabled, false);
    await assert.rejects(f.publish({ ...f.config, enabled: false }, { rows: f.rows }), /DISABLED/);
    await assert.rejects(f.publish(f.config, { rows: f.rows }), { code: 'ENOENT' });
    await assert.rejects(f.load({ ...f.config, approvedBaseline: 'c'.repeat(64) }), /BASELINE_CHECKSUM_MISMATCH/);
    assert.deepEqual(await fs.readdir(f.config.stateRoot), []);
    assert.deepEqual(await fs.readFile(f.config.destination), f.baseline);
});

test('408-variant dry run and publication preserve exact image overrides, grouping, and fresh prices and stock', async t => {
    const f = await fixture(t);
    assert.equal((await f.load()).products, 408);
    f.rows[121].product.price = '3500.00 LKR';
    f.rows[121].product.sale_price = '3000.00 LKR';
    f.rows[121].product.availability = 'out of stock';
    const before = await fs.readdir(f.config.stateRoot);
    const dry = await f.publish({ ...f.config, enabled: false }, { rows: f.rows, dryRun: true });
    assert.equal(dry.phase, 'validated');
    assert.deepEqual(await fs.readdir(f.config.stateRoot), before);
    assert.deepEqual(await fs.readFile(f.config.destination), f.baseline);
    const result = await f.publish(f.config, { rows: f.rows });
    const csv = await fs.readFile(f.config.destination, 'utf8');
    const expected = f.products.map(product => product.id === 'sw-v-122'
        ? { ...product, price: '3500.00 LKR', sale_price: '3000.00 LKR', availability: 'out of stock' } : product);
    expected.sort((a, b) => a.id.localeCompare(b.id, 'en'));
    assert.equal(csv, generateMetaCatalogCsv(expected));
    assert.equal(result.products, 408);
    assert.equal(dry.sha256, result.sha256);
    assert.equal(result.metaIngestion, 'unverified');
    assert.equal((await fs.stat(f.config.destination)).mode & 0o777, 0o644);
    assert.equal((await mediaFeedStatus(f.config)).stale, false);
    const second = await f.publish(f.config, { rows: f.rows.reverse(), now: () => Date.now() + 1000 });
    assert.equal(second.phase, 'refreshed_unchanged');
    assert.equal(second.publishedAt, result.publishedAt);
    assert.notEqual(second.generatedAt, result.generatedAt);
    assert.equal((await mediaFeedStatus(f.config, () => Date.now() + 1860000)).stale, true);
});

test('duplicate IDs, retailer removal, group changes, malformed CSV and bad images leave the last good file intact', async t => {
    const f = await fixture(t);
    await f.load();
    const duplicates = [...f.rows, f.rows[0]];
    await assert.rejects(f.publish(f.config, { rows: duplicates }), /DUPLICATE_ID/);
    await assert.rejects(f.publish(f.config, { rows: f.rows.slice(1) }), /RETAILER_REMOVAL_BLOCKED/);
    const regrouped = rowsFor(f.products);
    regrouped[0].product.item_group_id = 'sw-p-52854b3a-001a-4ccc-8e5d-fa16aac89770';
    await assert.rejects(f.publish(f.config, { rows: regrouped }), /ITEM_GROUP_CHANGED/);
    const invalidPrice = rowsFor(f.products);
    invalidPrice[0].product.sale_price = '9999.00 LKR';
    await assert.rejects(f.publish(f.config, { rows: invalidPrice }), /CSV_INVALID/);
    const extra = { ...f.products[0], id: 'sw-v-409', link: f.products[0].link.replace('variant=1', 'variant=409') };
    await assert.rejects(f.publish(f.config, {
        rows: [...f.rows, ...rowsFor([extra])], resolveImage: async () => ({ url: 'https://unapproved.invalid/test.jpg' })
    }), /Invalid prepared Meta image URL/);
    assert.deepEqual(await fs.readFile(f.config.destination), f.baseline);
});

test('new items use prepared images, overlapping writers are rejected, and an old rollback cannot remove a new item', async t => {
    const f = await fixture(t);
    await f.load();
    const extra = { ...f.products[0], id: 'sw-v-409', link: f.products[0].link.replace('variant=1', 'variant=409') };
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const attempt = f.publish(f.config, {
        rows: [...f.rows, ...rowsFor([extra])], async resolveImage() {
            started.resolve();
            await resume.promise;
            return { url: additional };
        }
    });
    await started.promise;
    try {
        assert.deepEqual(await fs.readFile(f.config.destination), f.baseline);
        await assert.rejects(f.publish(f.config, { rows: f.rows }), /PUBLISHER_LOCK_UNAVAILABLE/);
    } finally {
        resume.resolve();
    }
    const publication = await attempt;
    assert.equal(publication.products, 409);
    assert.match(await fs.readFile(f.config.destination, 'utf8'), /sw-v-409/);
    await assert.rejects(f.publish({ ...f.config, enabled: false }, {
        rollbackSha: f.config.approvedBaseline, expectLiveSha: publication.sha256
    }), /ROLLBACK_ID_REMOVAL_OR_REGROUP_BLOCKED/);
});

test('receipt interruption recovers from an immutable snapshot and guarded rollback restores exact bytes', async t => {
    const f = await fixture(t);
    await f.load();
    f.rows[0].product.price = '3400.00 LKR';
    const initial = await f.publish(f.config, { rows: f.rows });
    await fs.unlink(path.join(f.config.stateRoot, 'status.json'));
    assert.equal((await mediaFeedStatus(f.config)).phase, 'publication_unverified');
    const recovered = await f.publish(f.config, { rows: f.rows });
    assert.equal(recovered.sha256, initial.sha256);
    await assert.rejects(f.publish(f.config, {
        rollbackSha: f.config.approvedBaseline, expectLiveSha: initial.sha256
    }), /DISABLE_BEFORE_ROLLBACK/);
    await assert.rejects(f.publish({ ...f.config, enabled: false }, {
        rollbackSha: f.config.approvedBaseline, expectLiveSha: 'c'.repeat(64)
    }), /LIVE_CHECKSUM_MISMATCH/);
    const restored = await f.publish({ ...f.config, enabled: false }, {
        rollbackSha: f.config.approvedBaseline, expectLiveSha: initial.sha256
    });
    assert.equal(restored.phase, 'rolled_back');
    assert.deepEqual(await fs.readFile(f.config.destination), f.baseline);
    assert.equal((await mediaFeedStatus(f.config)).stale, true);
});

test('refuses unsafe directories, symlinked feed, and baseline images from unapproved hosts', async t => {
    const f = await fixture(t);
    await assert.rejects(f.load({ ...f.config, stateRoot: path.dirname(f.config.destination) }), /UNSAFE_DIRECTORY/);
    const backup = f.config.destination + '.backup';
    await fs.copyFile(f.config.destination, backup);
    await fs.unlink(f.config.destination);
    await fs.symlink(backup, f.config.destination);
    await assert.rejects(f.load(), { code: 'ELOOP' });
    await fs.unlink(f.config.destination);
    const bad = Buffer.from(generateMetaCatalogCsv([{ ...f.products[0], image_link: 'https://unapproved.invalid/image.jpg' }]));
    await fs.writeFile(f.config.destination, bad);
    await assert.rejects(f.load({ ...f.config, approvedBaseline: hash(bad) }), /CSV_INVALID/);
});

test('ordinary primary and additional images refresh while stale pilot and intentional blank are retained', async t => {
    const f = await fixture(t);
    const { overrides } = await f.load();
    assert.equal(Object.keys(overrides).length, 5);
    const replacement = managed.replace('a'.repeat(64), 'd'.repeat(64));
    f.rows[122].product.image_link = replacement;
    f.rows[122].product.additional_image_link = managed;
    f.rows[121].product.image_link = replacement;
    const review = await f.publish(f.config, { rows: f.rows, dryRun: true, writeReview: true });
    const evidence = JSON.parse(await fs.readFile(path.join(review.reviewDirectory, 'review.json')));
    assert.equal(evidence.retailerInventory.length, 408);
    assert.deepEqual(evidence.staleOverrideIds, ['sw-v-122']);
    assert.deepEqual(evidence.changes.find(row => row.id === 'sw-v-123').fields, {
        image_link: { before: managed, after: replacement },
        additional_image_link: { before: additional, after: managed }
    });
    assert.equal(evidence.policy.overrides['sw-v-122'].desired.additional_image_link, '');
    assert.deepEqual(await fs.readFile(f.config.destination), f.baseline);
    const result = await f.publish(f.config, { rows: f.rows });
    assert.equal(result.sha256, review.sha256);
    assert.deepEqual((await mediaFeedStatus(f.config)).staleOverrideIds, ['sw-v-122']);
    const draft = path.join(review.reviewDirectory, 'policy.json');
    const prior = await fs.readFile(path.join(f.config.stateRoot, 'policy.json'));
    delete evidence.policy.overrides['sw-v-122'];
    await fs.writeFile(draft, JSON.stringify(evidence.policy));
    await updateMediaPolicy({ ...f.config, enabled: false }, draft, hash(prior));
    const updated = await f.publish(f.config, { rows: f.rows });
    assert.deepEqual(updated.staleOverrideIds, []);
    assert.notEqual(updated.sha256, result.sha256);
});

test('retirement and regroup require exact current-checksum approval and do not block subsequent price updates', async t => {
    const f = await fixture(t);
    await f.load();
    const prior = await fs.readFile(path.join(f.config.stateRoot, 'policy.json'));
    const rows = f.rows.slice(1);
    rows[0].product.item_group_id = 'sw-p-52854b3a-001a-4ccc-8e5d-fa16aac89770';
    const review = await f.publish(f.config, { rows, dryRun: true, writeReview: true });
    assert.equal(review.phase, 'blocked');
    const { removals, regroups, policy } = JSON.parse(await fs.readFile(path.join(review.reviewDirectory, 'review.json')));
    assert.deepEqual(removals, ['sw-v-1']);
    assert.equal(regroups.length, 1);
    const draft = path.join(review.reviewDirectory, 'policy.json');
    policy.approval = { liveSha256: review.previousSha256, removals, regroups };
    await fs.writeFile(draft, JSON.stringify(policy));
    await updateMediaPolicy({ ...f.config, enabled: false }, draft, hash(prior));
    await assert.rejects(f.publish(f.config, { rows: rows.slice(1) }), /RETAILER_REMOVAL_BLOCKED/);
    assert.equal((await f.publish(f.config, { rows })).products, 407);
    rows[0].product.price = '3400.00 LKR';
    assert.equal((await f.publish(f.config, { rows })).phase, 'published');
    await assert.rejects(f.publish(f.config, { rows: rows.slice(1) }), /RETAILER_REMOVAL_BLOCKED/);
});

test('snapshot budget blocks new publication without deleting backups or changing live bytes', async t => {
    const f = await fixture(t);
    await f.load();
    const large = await fs.open(path.join(f.config.stateRoot, 'e'.repeat(64) + '.csv'), 'wx');
    await large.truncate(256 * 1024 * 1024);
    await large.close();
    f.rows[0].product.price = '3400.00 LKR';
    await assert.rejects(f.publish(f.config, { rows: f.rows }), /SNAPSHOT_BUDGET_EXCEEDED/);
    assert.deepEqual(await fs.readFile(f.config.destination), f.baseline);
});
