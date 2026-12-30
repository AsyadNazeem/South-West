'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const r2 = require('../src/services/r2StorageService');

async function test() {
    const key = `items/images/${randomUUID()}.webp`;

    const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'southwest-r2-')
    );

    const localPath = path.join(tempDir, 'test.webp');

    let uploadAttempted = false;
    let failed = false;

    try {
        await sharp({
            create: {
                width: 100,
                height: 100,
                channels: 3,
                background: '#2563eb',
            },
        }).webp().toFile(localPath);

        console.log('PASS: Test image generated');
        console.log('Test object key:', key);

        uploadAttempted = true;

        const result = await r2.uploadImage(key, localPath);

        console.log('PASS: R2 upload successful');
        console.log('Image bytes:', result.bytes);
        console.log('CDN URL:', result.url);

        if (!await r2.objectExists(key)) {
            throw new Error('Uploaded object not found');
        }

        console.log('PASS: R2 object exists');

        const downloaded = await r2.readImage(key);
        const original = await fs.readFile(localPath);

        if (!downloaded.equals(original)) {
            throw new Error('Downloaded image mismatch');
        }

        console.log('PASS: Downloaded image matches original');

        const response = await fetch(result.url, {
            signal: AbortSignal.timeout(15000),
        });

        if (!response.ok) {
            throw new Error(
                `CDN returned HTTP ${response.status}`
            );
        }

        const contentType = response.headers.get('content-type');

        if (!contentType?.includes('image/webp')) {
            throw new Error('Incorrect CDN content type');
        }

        const cdnImage = Buffer.from(
            await response.arrayBuffer()
        );

        if (!cdnImage.equals(original)) {
            throw new Error('CDN image mismatch');
        }

        console.log('PASS: CDN image verified');

    } catch (error) {
        failed = true;

        console.error('FAIL:', error.name);
        console.error('Message:', error.message);

    } finally {
        if (uploadAttempted) {
            try {
                await r2.deleteImage(key);

                if (await r2.objectExists(key)) {
                    throw new Error('R2 object still exists');
                }

                console.log('PASS: Temporary R2 object deleted');

            } catch (error) {
                failed = true;

                console.error('FAIL: R2 cleanup failed');
                console.error('Error:', error.name);
                console.error('Check object:', key);
            }
        }

        await fs.rm(tempDir, {
            recursive: true,
            force: true,
        });

        console.log('PASS: Local temporary files removed');
    }

    if (failed) {
        console.error('\nR2 CONNECTION TEST FAILED');
        process.exitCode = 1;
    } else {
        console.log('\nALL R2 CONNECTION TESTS PASSED');
    }
}

test().catch(error => {
    console.error('Unexpected error:', error.message);
    process.exitCode = 1;
});
