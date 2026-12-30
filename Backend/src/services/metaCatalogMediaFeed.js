'use strict';

const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { validateMetaCatalog } = require('./metaCatalogGuard');
const { generateMetaCatalogCsv } = require('./metaCatalogCsv');
const { mapMetaCatalogImages } = require('./metaCatalogImageMapping');
const { acquireCatalogLock } = require('./metaCatalogLock');
const { publishMetaCatalogR2Feed } = require('./metaCatalogR2FeedPublisher');

const expectedName = 'meta-products.csv';
const maxFeedBytes = 32 * 1024 * 1024;
const sha = buffer => createHash('sha256').update(buffer).digest('hex');
const checksumPattern = /^[a-f0-9]{64}$/;
const validator = path.resolve(__dirname, '../../scripts/validateMetaCatalogCsv.py');
const safeError = code => new Error('META_CATALOG_MEDIA_' + code);

function mediaFeedConfig(env = process.env) {
    return {
        enabled: env.META_CATALOG_MEDIA_FEED_ENABLED === 'true',
        r2Enabled: env.META_CATALOG_MEDIA_R2_ENABLED === 'true',
        destination: env.META_CATALOG_MEDIA_FEED_PATH,
        stateRoot: env.META_CATALOG_MEDIA_STATE_DIR,
        approvedBaseline: env.META_CATALOG_MEDIA_BASELINE_SHA256
    };
}

async function checkedDirectory(name, privateDirectory = false) {
    if (!name || !path.isAbsolute(name) || path.normalize(name) !== name) throw safeError('INVALID_PATH');
    if (await fs.realpath(name) !== name) throw safeError('UNSAFE_PATH');
    const stat = await fs.stat(name);
    if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()) ||
        (privateDirectory ? (stat.mode & 0o077) : (stat.mode & 0o022))) throw safeError('UNSAFE_DIRECTORY');
    return name;
}

async function checkPaths({ destination, stateRoot, approvedBaseline }) {
    if (!destination || path.basename(destination) !== expectedName ||
        !checksumPattern.test(approvedBaseline || '')) throw safeError('INVALID_CONFIGURATION');
    const feedDir = await checkedDirectory(path.dirname(destination));
    if (destination !== path.join(feedDir, expectedName)) throw safeError('INVALID_PATH');
    const state = await checkedDirectory(stateRoot, true);
    const apart = (left, right) => left !== right && !left.startsWith(right + path.sep);
    if (!apart(state, feedDir) || !apart(feedDir, state) ||
        state.split(path.sep).includes('public_html')) throw safeError('STATE_MUST_BE_PRIVATE');
    return { feedDir, state };
}

async function readFile(filename, limit = maxFeedBytes) {
    const file = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || !stat.size || stat.size > limit) throw safeError('INVALID_FILE');
        const bytes = await file.readFile();
        if (bytes.length !== stat.size || (await file.stat()).mtimeMs !== stat.mtimeMs) throw safeError('FILE_CHANGED');
        return { bytes, mtimeMs: stat.mtimeMs };
    } finally {
        await file.close();
    }
}

async function parseFeed(bytes) {
    if (!bytes.length || bytes.length > maxFeedBytes) throw safeError('CSV_INVALID');
    return new Promise((resolve, reject) => {
        const child = execFile('python3', [validator, '--media-feed', '--emit-rows'],
            { timeout: 30000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
                if (error) return reject(safeError('CSV_INVALID'));
                try { resolve(JSON.parse(stdout)); } catch { reject(safeError('CSV_INVALID')); }
            });
        child.stdin.on('error', () => reject(safeError('CSV_INVALID')));
        child.stdin.end(bytes);
    });
}

async function writeAtomic(filename, bytes, { mode = 0o600, verify, immutable = false } = {}) {
    const directory = path.dirname(filename);
    const temp = path.join(directory, '.catalog-' + randomUUID());
    let handle;
    try {
        handle = await fs.open(temp, 'wx', 0o600);
        await handle.writeFile(bytes);
        await handle.chmod(mode);
        await handle.sync();
        await handle.close();
        handle = null;
        if (verify) await verify();
        if (immutable) {
            await fs.link(temp, filename).catch(async error => {
                if (error.code !== 'EEXIST') throw error;
                if (!(await readFile(filename)).bytes.equals(bytes)) throw safeError('BACKUP_CHECKSUM_MISMATCH');
            });
        } else {
            await fs.rename(temp, filename);
        }
        const parent = await fs.open(directory, 'r');
        try { await parent.sync(); } finally { await parent.close(); }
    } finally {
        await handle?.close();
        await fs.unlink(temp).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        });
    }
}

function snapshotPath(state, checksum) {
    if (!checksumPattern.test(checksum || '')) throw safeError('INVALID_CHECKSUM');
    return path.join(state, checksum + '.csv');
}

function imageMapping(product) {
    return { image_link: product.image_link, additional_image_link: product.additional_image_link || '' };
}

const pilotIds = new Set([48, 122, 211, 303, 367].map(id => 'sw-v-' + id));
const snapshotLimit = 256 * 1024 * 1024;
const policyPath = state => path.join(state, 'policy.json');
const sameMapping = (a, b) => a.image_link === b.image_link && a.additional_image_link === b.additional_image_link;

async function readPolicy(state) {
    return JSON.parse((await readFile(policyPath(state))).bytes);
}

async function importMediaBaseline(config, managedPath, managedSha) {
    if (config.enabled) throw safeError('DISABLE_BEFORE_POLICY_CHANGE');
    const { state } = await checkPaths(config);
    const release = await acquireCatalogLock(path.join(state, 'publisher.lock'));
    try {
        const { bytes } = await readFile(config.destination);
        if (sha(bytes) !== config.approvedBaseline) throw safeError('BASELINE_CHECKSUM_MISMATCH');
        const rows = await parseFeed(bytes);
        if (!checksumPattern.test(managedSha || '')) throw safeError('INVALID_CHECKSUM');
        const managed = (await readFile(managedPath)).bytes;
        if (sha(managed) !== managedSha) throw safeError('MANAGED_CHECKSUM_MISMATCH');
        const byId = new Map((await parseFeed(managed)).map(row => [row.id, row]));
        const overrides = {};
        for (const id of pilotIds) {
            const live = rows.find(row => row.id === id);
            const ordinary = byId.get(id);
            if (!live || !ordinary) throw safeError('OVERRIDE_REFERENCE_MISSING');
            const desired = imageMapping(live);
            const source = imageMapping(ordinary);
            if (!sameMapping(desired, source)) overrides[id] = { desired, source };
        }
        await writeAtomic(snapshotPath(state, config.approvedBaseline), bytes, { immutable: true });
        await writeAtomic(policyPath(state), JSON.stringify({ overrides, approval: null }, null, 2), { immutable: true });
        const otherImageDifferences = rows.filter(row => !pilotIds.has(row.id) && byId.has(row.id) &&
            !sameMapping(imageMapping(row), imageMapping(byId.get(row.id)))).map(row => row.id);
        return { phase: 'baseline_imported', sha256: config.approvedBaseline, products: rows.length,
            managedSha256: managedSha, overrides, otherImageDifferences,
            missingFromManaged: rows.filter(row => !byId.has(row.id)).map(row => row.id) };
    } finally {
        await release();
    }
}

async function updateMediaPolicy(config, filename, expectedSha) {
    if (config.enabled) throw safeError('DISABLE_BEFORE_POLICY_CHANGE');
    const { state } = await checkPaths(config);
    const release = await acquireCatalogLock(path.join(state, 'publisher.lock'));
    try {
        const prior = (await readFile(policyPath(state))).bytes;
        if (sha(prior) !== expectedSha) throw safeError('POLICY_CHECKSUM_MISMATCH');
        const bytes = (await readFile(filename)).bytes;
        const { overrides, approval } = JSON.parse(bytes);
        if (!overrides || Array.isArray(overrides) || typeof overrides !== 'object') throw safeError('INVALID_POLICY');
        const live = (await readFile(config.destination)).bytes;
        const rows = await parseFeed(live);
        const byId = new Map(rows.map(row => [row.id, row]));
        const mappingRows = [];
        for (const [id, entry] of Object.entries(overrides)) {
            const reference = byId.get(id) || rows[0];
            if (!/^sw-v-[1-9][0-9]*$/.test(id) || !entry?.desired || !entry?.source) throw safeError('INVALID_POLICY');
            for (const mapping of [entry.desired, entry.source]) {
                if (typeof mapping.image_link !== 'string' || typeof mapping.additional_image_link !== 'string') {
                    throw safeError('INVALID_POLICY');
                }
                mappingRows.push({ ...reference, ...imageMapping(mapping) });
            }
        }
        for (let index = 0; index < mappingRows.length; index += 2) {
            await parseFeed(Buffer.from(generateMetaCatalogCsv([mappingRows[index]])));
            await parseFeed(Buffer.from(generateMetaCatalogCsv([mappingRows[index + 1]])));
        }
        if (approval !== null && (approval?.liveSha256 !== sha(live) ||
            !Array.isArray(approval.removals) || !Array.isArray(approval.regroups) ||
            !approval.removals.every(id => byId.has(id)) ||
            !approval.regroups.every(change => change && byId.has(change.id) && byId.get(change.id).item_group_id === change.from &&
                typeof change.to === 'string' && change.to !== change.from))) throw safeError('INVALID_APPROVAL');
        if (!(await readFile(config.destination)).bytes.equals(live)) throw safeError('CONCURRENT_MODIFICATION');
        await writeAtomic(policyPath(state), bytes);
        return { phase: 'policy_updated', sha256: sha(bytes) };
    } finally {
        await release();
    }
}

function catalogueImageIdentity(value) {
    if (typeof value !== 'string') return value;

    const local = value.match(
        /^https:\/\/api\.southwest\.lk\/uploads\/(meta-catalog\/images\/[a-f0-9]{64}\.jpg)$/
    );

    if (local) return local[1];

    const {
        isManagedCatalogueImageUrl,
        getManagedR2Key
    } = require('../utils/managedR2Image');

    if (isManagedCatalogueImageUrl(value)) {
        return getManagedR2Key(value);
    }

    return value;
}

function comparableCatalogueMapping(mapping) {
    return {
        image_link: catalogueImageIdentity(
            mapping.image_link
        ),
        additional_image_link: (
            mapping.additional_image_link || ''
        )
            .split(',')
            .map(value => catalogueImageIdentity(value.trim()))
            .join(',')
    };
}

function sameCatalogueImageMapping(left, right) {
    return sameMapping(
        comparableCatalogueMapping(left),
        comparableCatalogueMapping(right)
    );
}

async function generateCandidate(rows, policy, resolveImage) {
    validateMetaCatalog(rows);
    const products = rows.filter(row => row.product).map(row => row.product);
    if (new Set(products.map(row => row.id)).size !== products.length) throw safeError('DUPLICATE_ID');
    const mapped = await mapMetaCatalogImages(products, { resolveImage });
    const staleOverrides = [];
    for (const product of mapped) {
        const override = policy.overrides[product.id];
        if (!override) continue;
        const source = imageMapping(product);
        if (!sameCatalogueImageMapping(source, override.source)) staleOverrides.push({ id: product.id, source });
        Object.assign(product, imageMapping(override.desired));
    }
    mapped.sort((a, b) => a.id.localeCompare(b.id, 'en'));
    return { candidate: Buffer.from(generateMetaCatalogCsv(mapped)), staleOverrides };
}

function compareRows(current, candidate) {
    const before = new Map(current.map(row => [row.id, row]));
    const after = new Set(candidate.map(row => row.id));
    const removals = current.filter(row => !after.has(row.id)).map(row => row.id).sort();
    const regroups = [];
    const changes = [];
    const fields = ['price', 'sale_price', 'sale_price_effective_date', 'availability', 'image_link', 'additional_image_link', 'video[0].url'];
    for (const row of candidate) {
        const previous = before.get(row.id);
        if (!previous) continue;
        if (previous.item_group_id !== row.item_group_id) {
            regroups.push({ id: row.id, from: previous.item_group_id, to: row.item_group_id });
        }
        const changed = fields.filter(field => previous[field] !== row[field]);
        if (changed.length) changes.push({ id: row.id, fields: Object.fromEntries(
            changed.map(field => [field, { before: previous[field], after: row[field] }])
        ) });
    }
    return { removals, regroups, changes, additions: candidate.filter(row => !before.has(row.id)).map(row => row.id) };
}

function approves(approval, liveSha256, { removals, regroups }) {
    if (!removals.length && !regroups.length) return true;
    if (approval?.liveSha256 !== liveSha256) return false;
    const groupKeys = changes => changes.map(({ id, from, to }) => JSON.stringify([id, from, to])).sort();
    return JSON.stringify([...approval.removals].sort()) === JSON.stringify(removals) &&
        JSON.stringify(groupKeys(approval.regroups)) === JSON.stringify(groupKeys(regroups));
}

async function ensureSnapshotBudget(state, pending) {
    const names = (await fs.readdir(state)).filter(name => /^[a-f0-9]{64}\.csv$/.test(name));
    let total = 0;
    for (const name of names) total += (await fs.lstat(path.join(state, name))).size;
    const extra = pending.filter(([checksum]) => !names.includes(checksum + '.csv'))
        .reduce((sum, [, bytes]) => sum + bytes.length, 0);
    if (extra && total + extra > snapshotLimit) throw safeError('SNAPSHOT_BUDGET_EXCEEDED');
}

async function readReceipt(state) {
    try {
        const { bytes } = await readFile(path.join(state, 'status.json'));
        return JSON.parse(bytes);
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

async function mediaFeedStatus(config, now = Date.now) {
    const { state } = await checkPaths(config);
    const current = await readFile(config.destination);
    const checksum = sha(current.bytes);
    const receipt = await readReceipt(state);
    const matched = receipt?.sha256 === checksum;
    const age = matched ? now() - Date.parse(receipt.generatedAt) : NaN;
    return {
        phase: matched ? receipt.phase : 'publication_unverified',
        sha256: checksum, bytes: current.bytes.length,
        products: matched ? receipt.products : null,
        previousSha256: matched ? receipt.previousSha256 : null,
        generatedAt: matched ? receipt.generatedAt : null,
        publishedAt: matched ? receipt.publishedAt : null,
        fileModifiedAt: new Date(current.mtimeMs).toISOString(),
        staleOverrideIds: matched ? receipt.staleOverrideIds || [] : [],
        stale: !(age >= 0 && age <= 30 * 60 * 1000),
        metaIngestion: 'unverified'
    };
}

async function publishMediaFeed(config, { rows, resolveImage, dryRun = false, writeReview = false, rollbackSha, expectLiveSha, now = Date.now, publishR2Feed = publishMetaCatalogR2Feed } = {}) {
    if (!dryRun && !rollbackSha && !config.enabled) throw safeError('DISABLED');
    if (rollbackSha && config.enabled) throw safeError('DISABLE_BEFORE_ROLLBACK');
    if (rollbackSha && (dryRun || !checksumPattern.test(expectLiveSha || ''))) throw safeError('ROLLBACK_REQUIRES_EXPECTED_LIVE_SHA');
    const { state } = await checkPaths(config);
    const release = await acquireCatalogLock(path.join(state, 'publisher.lock'));
    try {
        const current = (await readFile(config.destination)).bytes;
        const previousSha256 = sha(current);
        if (expectLiveSha && previousSha256 !== expectLiveSha) throw safeError('LIVE_CHECKSUM_MISMATCH');
        const baseline = (await readFile(snapshotPath(state, config.approvedBaseline))).bytes;
        if (sha(baseline) !== config.approvedBaseline) throw safeError('BASELINE_CHECKSUM_MISMATCH');
        const currentRows = await parseFeed(current);
        const policy = rollbackSha ? null : await readPolicy(state);
        const receipt = await readReceipt(state);
        // Recover an interrupted receipt write only from immutable bytes already recorded by this publisher.
        if (previousSha256 !== config.approvedBaseline && receipt?.sha256 !== previousSha256) {
            const recorded = (await readFile(snapshotPath(state, previousSha256))).bytes;
            if (!recorded.equals(current)) throw safeError('UNRECOGNIZED_LIVE_FEED');
        }
        const generatedAt = rollbackSha ? null : new Date(now()).toISOString();
        const { candidate, staleOverrides } = rollbackSha
            ? { candidate: (await readFile(snapshotPath(state, rollbackSha))).bytes, staleOverrides: [] }
            : await generateCandidate(rows, policy, resolveImage);
        const checksum = sha(candidate);
        if (rollbackSha && checksum !== rollbackSha) throw safeError('ROLLBACK_CHECKSUM_MISMATCH');
        const candidateRows = await parseFeed(candidate);
        if (rollbackSha) {
            const restored = new Map(candidateRows.map(product => [product.id, product.item_group_id]));
            if (restored.size !== currentRows.length || currentRows.some(product => restored.get(product.id) !== product.item_group_id)) {
                throw safeError('ROLLBACK_ID_REMOVAL_OR_REGROUP_BLOCKED');
            }
        }
        const products = candidateRows.length;
        const differences = compareRows(currentRows, candidateRows);
        const publishable = rollbackSha || approves(policy.approval, previousSha256, differences);
        if (dryRun) {
            const summary = { phase: publishable ? 'validated' : 'blocked', sha256: checksum, products,
                previousSha256, generatedAt, staleOverrideIds: staleOverrides.map(row => row.id) };
            if (writeReview) {
                const directory = await fs.mkdtemp(path.join(state, 'review-'));
                await writeAtomic(path.join(directory, expectedName), candidate);
                await writeAtomic(path.join(directory, 'review.json'), JSON.stringify({
                    ...summary, ...differences, staleOverrides, policy,
                    retailerInventory: candidateRows.map(({ id, item_group_id }) => ({ id, item_group_id }))
                }, null, 2));
                summary.reviewDirectory = directory;
            }
            return summary;
        }
        if (!publishable) throw safeError(differences.removals.length ? 'RETAILER_REMOVAL_BLOCKED' : 'ITEM_GROUP_CHANGED');
        const changed = !candidate.equals(current);
        await ensureSnapshotBudget(state, changed ? [[checksum, candidate], [previousSha256, current]] : [[previousSha256, current]]);
        await writeAtomic(snapshotPath(state, previousSha256), current, { immutable: true });
        if (changed) {
            await writeAtomic(snapshotPath(state, checksum), candidate, { immutable: true });
        }

        // Publish the exact approved candidate to R2 and verify its bytes before
        // completing the local publication receipt.
        if (config.r2Enabled) {
            try {
                await publishR2Feed(candidate);
            } catch {
                throw safeError('R2_PUBLISH_FAILED');
            }
        }

        if (changed) {
            await writeAtomic(config.destination, candidate, {
                mode: 0o644,
                async verify() {
                    if (!(await readFile(config.destination)).bytes.equals(current)) throw safeError('CONCURRENT_MODIFICATION');
                }
            });
        }
        const publishedAt = changed || receipt?.sha256 !== checksum
            ? new Date((await readFile(config.destination)).mtimeMs).toISOString() : receipt.publishedAt;
        const report = {
            phase: rollbackSha ? 'rolled_back' : changed ? 'published' : 'refreshed_unchanged',
            sha256: checksum, products,
            previousSha256: changed ? previousSha256 : receipt?.previousSha256 || null,
            generatedAt, publishedAt, staleOverrideIds: staleOverrides.map(row => row.id), metaIngestion: 'unverified'
        };
        await writeAtomic(path.join(state, 'status.json'), JSON.stringify(report));
        return report;
    } finally {
        await release?.();
    }
}

module.exports = { mediaFeedConfig, importMediaBaseline, updateMediaPolicy, mediaFeedStatus, publishMediaFeed };
