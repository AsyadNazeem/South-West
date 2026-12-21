'use strict';

const express = require('express');
const { rateLimit } = require('express-rate-limit');

const {
    metaCatalog
} = require('../services/metaCatalog');

const {
    generateMetaCatalogCsv
} = require('../services/metaCatalogCsv');

const {
    validateMetaCatalog
} = require('../services/metaCatalogGuard');

const {
    mapMetaCatalogImages
} = require('../services/metaCatalogImageMapping');

function createMetaCatalogRouter({
    loadCatalog = metaCatalog,
    mapImages = mapMetaCatalogImages
} = {}) {
    const router = express.Router();


    const feedLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 10,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: {
            error: 'Too many catalog feed requests'
        }
    });

    let pendingGeneration = null;

    async function buildFeed() {
        const rows = await loadCatalog();

        validateMetaCatalog(rows);

        const products = rows
            .filter(row => row.product)
            .map(row => row.product);

        if (!products.length) {
            throw new Error('Empty Meta catalog');
        }

        const ids = new Set(products.map(product => product.id));

        if (ids.size !== products.length) {
            throw new Error('Duplicate Meta catalog IDs');
        }

        const mappedProducts = await mapImages(products);

        return generateMetaCatalogCsv(mappedProducts);
    }

    router.get('/meta-products.csv', feedLimiter, async (req, res) => {
        res.set('Cache-Control', 'no-store');

        try {
            if (!pendingGeneration) {
                pendingGeneration = buildFeed().finally(() => {
                    pendingGeneration = null;
                });
            }

            const csv = await pendingGeneration;

            res.set({
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition':
                    'inline; filename="meta-products.csv"',
                'X-Content-Type-Options': 'nosniff'
            });

            return res.status(200).send(csv);

        } catch (error) {
            console.error(
                '[Meta Catalog] Feed generation failed:',
                error.name
            );

            return res.status(503).json({
                error: 'Catalog feed temporarily unavailable'
            });
        }
    });

    return router;
}

module.exports = createMetaCatalogRouter();
module.exports.createMetaCatalogRouter = createMetaCatalogRouter;
