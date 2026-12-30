'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const r2 = require('../src/services/r2StorageService');

const {
    verifyPublicImage
} = require('../src/services/catalogueR2Sync');

async function main() {
    const directory = await fs.mkdtemp(
        path.join(os.tmpdir(), 'southwest-r2-jpeg-')
    );

    const hash = crypto.randomBytes(32).toString('hex');
    const key = `meta-catalog/images/${hash}.jpg`;
    const filename = path.join(directory, 'test.jpg');

    let attempted = false;

    try {
        await sharp({
            create: {
                width: 1024,
                height: 768,
                channels: 3,
                background: '#ffffff'
            }
        }).jpeg({ quality: 85 }).toFile(filename);

        const expected = await fs.readFile(filename);

        console.log('PASS: Test JPEG generated');

        attempted = true;

        const result = await r2.uploadImage(key, filename);

        assert.equal(result.contentType, 'image/jpeg');

        console.log('PASS: Catalogue JPEG uploaded');
        console.log('CDN URL:', result.url);

        assert.equal(await r2.objectExists(key), true);

        console.log('PASS: R2 object verified');

        const downloaded = await r2.readImage(key);

        assert.deepEqual(downloaded, expected);

        console.log('PASS: R2 image bytes verified');

        await verifyPublicImage(result.url, expected);

        console.log('PASS: Public CDN image verified');

    } finally {
        try {
            if (attempted) {
                await r2.deleteImage(key);

                assert.equal(
                    await r2.objectExists(key),
                    false
                );

                console.log('PASS: Test object removed');
            }
        } finally {
            await fs.rm(directory, {
                recursive: true,
                force: true
            });

            console.log('PASS: Temporary files removed');
        }
    }

    console.log('ALL CATALOGUE JPEG CONNECTION TESTS PASSED');
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
