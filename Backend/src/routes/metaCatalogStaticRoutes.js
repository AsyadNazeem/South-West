'use strict';

const express = require('express');
const fs = require('node:fs/promises');
const path = require('node:path');

const {
    UPLOAD_ROOT
} = require('../utils/fileStorage');

const MAX_FEED_AGE_MS = 45 * 60 * 1000;

function createMetaCatalogStaticRouter({
    uploadRoot = UPLOAD_ROOT,
    maxAgeMs = MAX_FEED_AGE_MS,
    now = Date.now
} = {}) {
    const router = express.Router();

    const filename = path.join(
        uploadRoot,
        'meta-catalog',
        'products.csv'
    );

    router.get('/products.csv', async (req, res) => {
        res.set({
            'Cache-Control':
                'no-store, no-cache, must-revalidate, max-age=0',
            'Pragma': 'no-cache',
            'Expires': '0',
            'X-Content-Type-Options': 'nosniff'
        });

        try {
            const stat = await fs.lstat(filename);

            if (
                !stat.isFile() ||
                stat.isSymbolicLink() ||
                stat.size === 0 ||
                await fs.realpath(filename) !== filename
            ) {
                throw new Error('Invalid catalog file');
            }

            const age = now() - stat.mtimeMs;

            if (age < 0 || age > maxAgeMs) {
                throw new Error('Stale catalog file');
            }

            res.set({
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition':
                    'attachment; filename="products.csv"'
            });

            return res.sendFile(filename, {
                cacheControl: false,
                lastModified: true,
                acceptRanges: true
            }, error => {
                if (error && !res.headersSent) {
                    res.removeHeader('Content-Disposition');
                    res.status(503).json({
                        error: 'Catalog feed temporarily unavailable'
                    });
                } else if (error) {
                    res.destroy(error);
                }
            });
        } catch (error) {
            return res.status(503).json({
                error: 'Catalog feed temporarily unavailable'
            });
        }
    });

    return router;
}

module.exports = createMetaCatalogStaticRouter();
module.exports.createMetaCatalogStaticRouter =
    createMetaCatalogStaticRouter;
