'use strict';

const { comboCheckoutAdmitted } = require('./comboCheckoutGate');
const { createHash, randomBytes } = require('node:crypto');
const { createComboOfferCatalogue } = require('./comboOfferCatalogue');
const { configurationInput } = require('./comboOfferConfiguration');
const { formatPrice, priceUnits } = require('./comboOfferPricing');
const { HttpError } = require('../utils/requestHelpers');
const { canFulfilComboCart } = require('./comboCartAvailability');

function fitsComboStock(lines) {
    const { stock, independentStock } = lines[0].row;
    return independentStock == null ? canFulfilComboCart(stock, lines)
        : lines.reduce((quantity, line) => quantity + Number(line.quantity), 0) <= independentStock;
}
const { splitGuestCart } = require('./comboCartProtection');
const { readOnlineAvailability, sumAvailable } = require('./stockAvailability');
const { catalogId } = require('../utils/catalogId');

const MAX_LINES = 24;
const keyPattern = /^[0-9a-f]{64}$/;
const problem = (status, message, code) => Object.assign(new HttpError(status, message), { code });

function configurationKey(offerId, selections) {
    const canonical = selections.map(({ component_id, variant_id }) => [String(component_id), String(variant_id)])
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return createHash('sha256').update(JSON.stringify([String(offerId), canonical])).digest('hex');
}

function requestConfiguration(body) {
    if (!body || typeof body.slug !== 'string' || Object.keys(body).some(key => !['slug', 'revision', 'selections', 'quantity'].includes(key))) {
        throw problem(400, 'Send a combo slug, revision, selections and quantity.');
    }
    const { slug, ...config } = body;
    return { slug, ...configurationInput(config) };
}

function createComboCartService(models, guest) {
    const { sequelize, Cart, CartItem, ComboCartLine, ComboCartLineSelection, Customer, GuestCheckoutSession } = models;
    const catalogue = createComboOfferCatalogue(models);

    function operation(transaction) {
        const entries = new Map();
        const assessments = new Map();
        async function entry(line) {
            const cacheKey = line.offerId ? 'id:' + line.offerId : 'slug:' + line.slug;
            if (!entries.has(cacheKey)) {
                entries.set(cacheKey, catalogue.cartCatalogueEntry(line.slug, transaction, line.offerId).then(loaded => {
                    if (loaded) {
                        entries.set('id:' + loaded.offer.id, loaded);
                        entries.set('slug:' + loaded.offer.slug, loaded);
                    }
                    return loaded;
                }));
            }
            return entries.get(cacheKey);
        }
        async function assess(line) {
            const row = await entry(line);
            if (!row) return { issue: 'This combo is no longer available.' };
            const cacheKey = configurationKey(row.offer.id, line.selections) + ':' + line.quantity;
            if (!assessments.has(cacheKey)) assessments.set(cacheKey, assessConfiguration(line, row));
            return assessments.get(cacheKey);
        }
        async function assessConfiguration(line, row) {
            try {
                const { preview, name, slug, cover_image } = await catalogue.cartConfiguration(row, {
                    revision: row.offer.revision, selections: line.selections, quantity: line.quantity, confirm: false
                }, transaction);
                if (!preview.complete) return { row, issue: 'The products in this combo have changed. Review your selections.' };
                const selected = new Map(line.selections.map(choice => [choice.component_id, choice.variant_id]));
                const eligibleIds = row.included.map((component, index) =>
                    String(row.choices[index].find(choice => String(choice.variant_id) === selected.get(String(component.id))).id)
                );
                const snapshot = {
                    slug, name, cover_image, unit_price: preview.configured_price, product_count: preview.components.length,
                    components: preview.components.map(component => {
                        const variant = component.variants.find(option => option.id === selected.get(component.id));
                        return { name: component.name, variant_name: variant.variant_name,
                            attributes: variant.attributes, colors: variant.colors, price_addition: variant.price_addition };
                    })
                };
                return { row, snapshot, eligibleIds, available: preview.available };
            } catch (error) {
                if (error.code !== 'INELIGIBLE_VARIANT') throw error;
                return { row, issue: 'A selected variant is no longer eligible. Edit or remove this combo.' };
            }
        }
        return { entry, assess };
    }

    async function readRegistered(req, transaction, create = false, lock = false) {
        const owner = req.customer.id;
        if (lock) await Customer.findByPk(owner, { transaction, lock: transaction.LOCK.UPDATE });
        let parent = await Cart.findOne({
            where: { customer_id: owner, status: 'active' }, order: [['id', 'DESC']], transaction,
            ...(lock ? { lock: transaction.LOCK.UPDATE } : {})
        });
        if (!parent && create) parent = await Cart.create({ customer_id: owner, status: 'active' }, { transaction });
        if (!parent) return { lines: [], ordinaryCount: 0 };
        const records = await ComboCartLine.findAll({
            where: { cart_id: parent.id }, include: [{ model: ComboCartLineSelection, as: 'selections' }],
            order: [['id', 'ASC']], transaction
        });
        return {
            parent, records,
            ordinaryCount: Number(await CartItem.sum('quantity', { where: { cart_id: parent.id }, transaction }) || 0),
            lines: records.map(row => ({
                key: row.configuration_key, offerId: String(row.combo_offer_id), revision: row.revision,
                quantity: row.quantity, snapshot: row.snapshot,
                selections: row.selections.map(selection => ({ component_id: String(selection.component_id), variant_id: String(selection.variant_id) }))
            }))
        };
    }

    async function readGuest(req, transaction, create = false, lock = false) {
        let parent = await guest.getSession(req, transaction, lock);
        let token;
        if (!parent && create && !req.get('x-guest-checkout-token')) {
            token = randomBytes(32).toString('hex');
            parent = await GuestCheckoutSession.create({
                token_hash: createHash('sha256').update(token).digest('hex'),
                cart_items: [], expires_at: new Date(Date.now() + 86400000)
            }, { transaction });
        }
        if (!parent) throw problem(401, 'Guest checkout session is invalid or expired.');
        const { ordinary, combos } = splitGuestCart(parent.cart_items);
        if (!ordinary || combos.some(line => line.version !== 1)) throw problem(409, 'This guest cart version could not be loaded.');
        return { parent, ordinary, lines: combos, token, ordinaryCount: ordinary.reduce((sum, line) => sum + Number(line.quantity), 0) };
    }

    async function writeRegistered(cart, next, transaction) {
        const remaining = new Map(next.map(line => [line.key, line]));
        for (const existing of cart.records) {
            const line = remaining.get(existing.configuration_key);
            if (!line) {
                await existing.destroy({ transaction });
                continue;
            }
            remaining.delete(line.key);
            await existing.update({ revision: line.revision, quantity: line.quantity, snapshot: line.snapshot }, { transaction });
        }
        for (const line of remaining.values()) {
            const record = await ComboCartLine.create({ cart_id: cart.parent.id, combo_offer_id: line.offerId,
                configuration_key: line.key, revision: line.revision, quantity: line.quantity, snapshot: line.snapshot }, { transaction });
            await ComboCartLineSelection.bulkCreate(line.selections.map(choice => ({ ...choice, line_id: record.id })), { transaction });
        }
    }

    async function writeCart(isGuest, cart, next, transaction) {
        if (!isGuest) return writeRegistered(cart, next, transaction);
        await cart.parent.update({ cart_items: [
            ...cart.ordinary, ...next.map(line => ({ ...line, type: 'combo', version: 1 }))
        ] }, { transaction });
    }

    async function reviewedLine(input, tools) {
        const row = await tools.entry(input);
        if (!row) throw problem(404, 'This combo is no longer available.');
        if (input.revision !== row.offer.revision) {
            throw Object.assign(problem(409, 'This combo has changed. Review the current configuration and price.', 'STALE_COMBO_REVISION'),
                { data: { revision: row.offer.revision } });
        }
        const found = await tools.assess(input);
        if (found.issue || !found.snapshot) throw problem(422, found.issue || 'Select every included product.');
        if (!found.available) throw problem(409, 'The selected combo is unavailable at the requested quantity.');
        const offerId = String(row.offer.id);
        return { offerId, revision: input.revision, quantity: input.quantity, selections: input.selections,
            key: configurationKey(offerId, input.selections), snapshot: found.snapshot };
    }

    async function checkDemand(lines, offerIds, tools) {
        if (lines.length > MAX_LINES) throw problem(400, 'Combo cart line limit reached.');
        for (const id of offerIds) {
            const assessed = [];
            for (const line of lines.filter(entry => entry.offerId === id)) {
                const result = await tools.assess(line);
                if (result.eligibleIds) assessed.push({ ...result, quantity: line.quantity });
            }
            if (assessed.length && !fitsComboStock(assessed)) {
                throw problem(409, 'The combined quantity of these combo configurations exceeds available stock.');
            }
        }
    }

    function combine(lines, line) {
        const same = lines.find(entry => entry.key === line.key);
        if (!same) return [...lines, line];
        const quantity = same.quantity + line.quantity;
        if (quantity > 999) throw problem(400, 'Combo quantity must be between 1 and 999.');
        return lines.map(entry => entry === same ? { ...line, quantity } : entry);
    }

    async function present(cart, lines, tools) {
        const assessed = await Promise.all(lines.map(tools.assess));
        const unavailable = new Set();
        for (const id of new Set(lines.map(line => line.offerId))) {
            const group = assessed.flatMap((result, index) =>
                lines[index].offerId === id && result.eligibleIds ? [{ ...result, quantity: lines[index].quantity }] : []
            );
            if (group.length && !fitsComboStock(group)) unavailable.add(id);
        }
        return {
            lines: lines.map((line, index) => {
                const result = assessed[index];
                const snapshot = result.snapshot || line.snapshot;
                const priceChanged = Boolean(result.snapshot && result.snapshot.unit_price !== line.snapshot.unit_price);
                const available = !result.issue && !unavailable.has(line.offerId) && result.available;
                const revision = result.row?.offer.revision ?? line.revision;
                return {
                    ...snapshot, key: line.key, quantity: line.quantity, selections: line.selections, revision,
                    line_total: formatPrice(priceUnits(snapshot.unit_price) * BigInt(line.quantity)),
                    previous_unit_price: priceChanged ? line.snapshot.unit_price : null,
                    available, editable: Boolean(result.row),
                    issue: result.issue || (!available ? 'The cart exceeds current stock for this configuration.'
                        : revision !== line.revision ? 'This combo changed. Review your configuration.' : null)
                };
            }),
            count: cart.ordinaryCount + lines.reduce((sum, entry) => sum + entry.quantity, 0)
        };
    }

    return {
        direct(req, isGuest) {
            if (!comboCheckoutAdmitted(req)) throw problem(409, 'Combo checkout is unavailable.');
            return sequelize.transaction(async transaction => {
                const tools = operation(transaction);
                const line = await reviewedLine(requestConfiguration(req.body), tools);
                if ((await tools.entry(line)).independentStock == null) {
                    throw problem(409, 'Independent combo inventory is required for direct checkout.');
                }
                const token = randomBytes(32).toString('hex');
                const tokenHash = createHash('sha256').update(token).digest('hex');
                const expires = new Date(Date.now() + 30 * 60 * 1000);
                if (isGuest) {
                    await GuestCheckoutSession.create({ token_hash: tokenHash, expires_at: expires,
                        cart_items: [{ ...line, type: 'combo', version: 1 }]
                    }, { transaction });
                } else {
                    await sequelize.query(`INSERT INTO combo_direct_checkout_sessions
                        (token_hash,customer_id,configuration,expires_at) VALUES (:tokenHash,:customer,:configuration,:expires)`, {
                        replacements: { tokenHash, customer: req.customer.id, configuration: JSON.stringify(line), expires }, transaction
                    });
                }
                return { checkout_url: isGuest ? `/checkout/address/${token}` : `/checkout/${token}` };
            });
        },
        execute(req, isGuest, action, key) {
            if (key !== undefined && !keyPattern.test(key)) throw problem(404, 'Combo cart line not found.');
            return sequelize.transaction(async transaction => {
                const read = isGuest ? readGuest : readRegistered;
                const cart = await read(req, transaction, action === 'add', action !== 'list');
                const tools = operation(transaction);
                if (action === 'list') return { data: await present(cart, cart.lines, tools) };
                const current = cart.lines.find(line => line.key === key);
                if (action !== 'add' && !current) throw problem(404, 'Combo cart line not found.');

                let next = cart.lines.filter(line => line !== current);
                if (action !== 'remove') {
                    if (action === 'quantity' && (!Number.isInteger(req.body?.quantity) || Object.keys(req.body).some(key => key !== 'quantity'))) {
                        throw problem(400, 'Send a combo quantity.');
                    }
                    const input = action === 'quantity'
                        ? { ...current, ...configurationInput({ revision: current.revision, selections: current.selections, quantity: req.body.quantity }) }
                        : requestConfiguration(req.body);
                    if (current) {
                        const row = await tools.entry(current);
                        if (!row || (action !== 'quantity' && row.offer.slug !== input.slug)) throw problem(409, 'The selected offer no longer matches this cart line.');
                    }
                    const line = await reviewedLine(input, tools);
                    if (action === 'quantity') line.snapshot = { ...line.snapshot, unit_price: current.snapshot.unit_price };
                    next = combine(next, line);
                    await checkDemand(next, new Set([line.offerId]), tools);
                }
                await writeCart(isGuest, cart, next, transaction);
                return { data: await present(cart, next, tools), token: cart.token };
            });
        },
        merge(req) {
            return sequelize.transaction(async transaction => {
                const source = await readGuest(req, transaction, false, true);
                if (!source.lines.length) return { merged: false };
                const target = await readRegistered(req, transaction, true, true);
                const tools = operation(transaction);
                let next = target.lines;
                for (const entry of source.lines) next = combine(next, await reviewedLine(entry, tools));
                await checkDemand(next, new Set(source.lines.map(line => line.offerId)), tools);

                // Transfer ordinary guest lines using the existing guest price, identity
                // and stock validator before writing the registered cart equivalents.
                const ordinary = source.ordinary.length ? await guest.validateCartItems(source.ordinary, transaction) : [];
                for (const item of ordinary) {
                    const variantId = catalogId(item.variant_id);
                    const existing = await CartItem.findOne({ where: { cart_id: target.parent.id, variant_id: variantId },
                        transaction, lock: transaction.LOCK.UPDATE });
                    const quantity = Number(item.quantity) + Number(existing?.quantity || 0);
                    const available = sumAvailable(await readOnlineAvailability(models, [variantId], { transaction }));
                    if (quantity > available) throw problem(409, 'An ordinary item exceeds available stock. Your guest cart was preserved.');
                    const unit_price = item.unit_price;
                    if (existing) await existing.update({ quantity, unit_price }, { transaction });
                    else await CartItem.create({ cart_id: target.parent.id, item_id: item.item_id,
                        variant_id: variantId, quantity, unit_price }, { transaction });
                }
                await writeRegistered(target, next, transaction);
                await source.parent.update({ cart_items: [] }, { transaction });
                target.ordinaryCount += source.ordinaryCount;
                return { merged: true, data: await present(target, next, tools) };
            });
        }
    };
}

module.exports = { createComboCartService, configurationKey };
