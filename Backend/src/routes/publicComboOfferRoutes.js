'use strict';

const express = require('express');
const sharp = require('sharp');
const { createComboOfferCatalogue } = require('../services/comboOfferCatalogue');
const { configurationInput } = require('../services/comboOfferConfiguration');
const { HttpError } = require('../utils/requestHelpers');
const { createComboCartService } = require('../services/comboCart');
const { createGuestCheckoutSessionLimiter } = require('../middleware/guestCheckoutRateLimit');
const { readComboImage } = require('../services/comboOfferImages');

function unavailable(_req, res) {
    res.set('Cache-Control', 'no-store').status(404).json({ message: 'Combo offers are unavailable.' });
}

function enabledRouter(models) {
    const router = express.Router();
    const catalogue = createComboOfferCatalogue(models);
    const missing = res => res.status(404).json({ message: 'Combo offer not found.' });
    router.use((_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });
    const cart = createComboCartService(models, require('../controllers/guestCheckoutController'));
    const customerAuth = require('../middleware/customerAuthMiddleware');
    const respond = handler => async (req, res) => {
        try {
            res.json(await handler(req));
        } catch (error) {
            const status = error instanceof HttpError ? error.status : error.statusCode;
            if (!status) throw error;
            res.status(status).json({ message: error.message, code: error.code, data: error.data });
        }
    };
    for (const mode of ['guest', 'customer']) {
        const path = '/cart/' + mode;
        const guest = mode === 'guest';
        router.use(path, express.json({ limit: '8kb' }));
        if (!guest) router.use(path, customerAuth);
        router.get(path, respond(req => cart.execute(req, guest, 'list')));
        router.post(path, respond(req => cart.execute(req, guest, 'add')));
        router.patch(path + '/:key/quantity', respond(req => cart.execute(req, guest, 'quantity', req.params.key)));
        router.patch(path + '/:key', respond(req => cart.execute(req, guest, 'edit', req.params.key)));
        router.delete(path + '/:key', respond(req => cart.execute(req, guest, 'remove', req.params.key)));
    }
    router.post('/cart/customer/merge-guest', respond(req => cart.merge(req)));
    router.post('/checkout/guest', createGuestCheckoutSessionLimiter, express.json({ limit: '8kb' }), respond(req => cart.direct(req, true)));
    router.post('/checkout/customer', express.json({ limit: '8kb' }), customerAuth, respond(req => cart.direct(req, false)));

    router.get('/', async (req, res) => {
        const { search = '', sort = 'newest', page = '1', placement } = req.query;
        if (typeof search !== 'string' || search.length > 100 ||
            !['newest', 'price-asc', 'price-desc'].includes(sort) || typeof page !== 'string' ||
            !/^(?:[1-9][0-9]?|100)$/.test(page) || (placement !== undefined && placement !== 'homepage')) {
            return res.status(400).json({ message: 'Invalid catalogue query.' });
        }
        res.json(await catalogue.list(placement === 'homepage'
            ? { featured: true }
            : { search: search.trim(), sort, page: Number(page) }));
    });
    router.get('/:slug/images/:id', async (req, res) => {
        if (!/^[1-9][0-9]{0,19}$/.test(req.params.id)) return missing(res);
        const image = await catalogue.image(req.params.slug, req.params.id);
        const file = image && await readComboImage(image.storage_key);
        if (!file) return missing(res);
        res.set('X-Content-Type-Options', 'nosniff');
        if (req.query.size === 'card') {
            const thumbnail = await sharp(file.path).resize({ width: 960, height: 480, fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
            return res.type('webp').send(thumbnail);
        }
        res.type('webp').sendFile(file.path, { cacheControl: false, lastModified: false });
    });
    router.post('/:slug/configuration', express.json({ limit: '8kb' }), async (req, res) => {
        try {
            const data = await catalogue.configuration(req.params.slug, configurationInput(req.body));
            return data ? res.json({ data }) : missing(res);
        } catch (error) {
            if (!(error instanceof HttpError)) throw error;
            return res.status(error.status).json({ code: error.code, message: error.message, data: error.data });
        }
    });
    router.get('/:slug', async (req, res) => {
        const data = await catalogue.detail(req.params.slug);
        return data ? res.json({ data: { ...data, cart_enabled: true } }) : missing(res);
    });
    return router;
}

// Public access requires verified application admission.
const publicComboOfferRoutes = express.Router();

const {
    comboCheckoutAdmitted
} = require('../services/comboCheckoutGate');

publicComboOfferRoutes.use((req, res, next) => {
    if (!comboCheckoutAdmitted(req)) {
        return unavailable(req, res);
    }

    return next();
});

publicComboOfferRoutes.use(
    enabledRouter(require('../models'))
);

async function disposableComboOfferRoutes(models) {
    const error = new Error('Public combo catalogue fixtures require a disposable socket-only MySQL database.');
    if (process.env.NODE_ENV !== 'test') throw error;
    const [[identity]] = await models.sequelize.query(
        'SELECT DATABASE() AS db, @@skip_networking AS localOnly, @@socket AS socket'
    );
    const socket = path => path?.replace(/^\/private/, '');
    if (!/^sw_combo_test_[0-9a-f]{16}$/.test(identity.db) ||
        Number(identity.localOnly) !== 1 || !/^\/tmp\/sw-combo-db\.[A-Za-z0-9]+\/mysql\.sock$/.test(socket(identity.socket)) ||
        socket(identity.socket) !== socket(process.env.COMBO_TEST_SOCKET)) {
        throw error;
    }
    return enabledRouter(models);
}

module.exports = { publicComboOfferRoutes, disposableComboOfferRoutes };
