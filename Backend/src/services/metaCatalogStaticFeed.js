'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const { execFile } = require('node:child_process');


const VALIDATOR_PATH = path.resolve(
    __dirname,
    '../../scripts/validateMetaCatalogCsv.py'
);

const {
    validateMetaCatalog
} = require('./metaCatalogGuard');

const {
    mapMetaCatalogImages
} = require('./metaCatalogImageMapping');

const {
    generateMetaCatalogCsv
} = require('./metaCatalogCsv');

async function publishMetaCatalogFeed(
    rows,
    {
        uploadRoot,
        mapImages = mapMetaCatalogImages
    } = {}
) {
    validateMetaCatalog(rows);

    if (!uploadRoot || !path.isAbsolute(uploadRoot)) {
        throw new Error('Invalid catalog upload root');
    }

    const products = rows
        .filter(row => row.product)
        .map(row => row.product);

    const ids = new Set(products.map(p => p.id));

    if (!products.length || ids.size !== products.length) {
        throw new Error('Invalid catalog product IDs');
    }

    const mapped = await mapImages(products);

    if (
        mapped.length !== products.length ||
        mapped.some((p, i) => p.id !== products[i].id)
    ) {
        throw new Error('Catalog mapping mismatch');
    }

    const csv = generateMetaCatalogCsv(mapped);

    const directory = path.join(
        uploadRoot,
        'meta-catalog'
    );

    await fs.mkdir(directory, {
        recursive: true
    });

    if (await fs.realpath(directory) !== directory) {
        throw new Error('Unsafe catalog directory');
    }

    const destination = path.join(
        directory,
        'products.csv'
    );

    const temporary = path.join(
        directory,
        `.${crypto.randomUUID()}.tmp`
    );

    try {
        try {
            const stat = await fs.lstat(destination);

            if (!stat.isFile() || stat.isSymbolicLink()) {
                throw new Error('Unsafe catalog destination');
            }
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }

        await fs.writeFile(temporary, csv, {
            encoding: 'utf8',
            flag: 'wx',
            mode: 0o600
        });

        const validationInput = await fs.readFile(temporary);

        await new Promise((resolve, reject) => {
            const child = execFile(
                'python3',
                [VALIDATOR_PATH],
                {
                    timeout: 30000,
                    maxBuffer: 1024 * 1024
                },
                (error, stdout, stderr) => {
                    if (error) {
                        const details = (
                            stderr || stdout || error.message
                        ).trim();

                        reject(new Error(
                            'CSV validation failed: ' + details
                        ));
                        return;
                    }

                    resolve();
                }
            );

            child.stdin.on('error', reject);
            child.stdin.end(validationInput);
        });

        await fs.rename(temporary, destination);

        return {
            products: products.length,
            bytes: Buffer.byteLength(csv),
            sha256: crypto
                .createHash('sha256')
                .update(csv)
                .digest('hex')
        };
    } finally {
        await fs.unlink(temporary).catch(error => {
            if (error.code !== 'ENOENT') throw error;
        });
    }
}

module.exports = {
    publishMetaCatalogFeed
};
