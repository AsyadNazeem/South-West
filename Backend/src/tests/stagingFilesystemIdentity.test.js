'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    verifyDirectoryIdentity,
    verifyStagingFilesystemIdentity
} = require('../config/stagingFilesystemIdentity');

const uploadRoot =
    '/home/southwes/southwest-staging-storage/uploads';

const warrantyRoot =
    '/home/southwes/southwest-staging-storage/private/warranty';

const validEnv = Object.freeze({
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DB_NAME: 'southwes_staging',
    DB_USER: 'southwes_stgapp',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    PAYABLE_LIVE_ENABLED: 'false',
    SANDBOX_DISABLE_EMAILS: 'true',
    CUSTOMER_APP_URL: 'https://staging.southwest.lk',
    CUSTOMER_FRONTEND_URL: 'https://staging.southwest.lk',
    ADMIN_APP_URL: 'https://admin-staging.southwest.lk',
    PUBLIC_SITE_URL: 'https://staging.southwest.lk',
    PUBLIC_API_URL: 'https://api-staging.southwest.lk',
    FILE_BASE_URL: 'https://api-staging.southwest.lk',
    UPLOAD_ROOT: uploadRoot,
    WARRANTY_STORAGE: warrantyRoot,
    CORS_ORIGINS:
        'https://staging.southwest.lk,https://admin-staging.southwest.lk',
    WARRANTY_VIDEO_ENABLED: 'false',
    WARRANTY_WORKER_URL: '',
    WARRANTY_WORKER_TOKEN: ''
});

function mockFilesystem({
    missing = null,
    symlink = null,
    nonDirectory = null,
    resolved = null,
    resolutionFailure = false,
    denied = null
} = {}) {
    const inspected = [];
    const accessed = [];

    return {
        inspected,
        accessed,

        readdirSync() { return []; },

        lstatSync(directory) {
            inspected.push(directory);

            if (directory === missing) {
                throw new Error('ENOENT');
            }

            return {
                isSymbolicLink: () => directory === symlink,
                isDirectory: () => directory !== nonDirectory
            };
        },

        realpathSync(directory) {
            if (resolutionFailure) {
                throw new Error('Resolution failed');
            }

            return resolved || directory;
        },

        accessSync(directory, mode) {
            accessed.push(directory);

            assert.equal(
                mode,
                fs.constants.R_OK |
                fs.constants.W_OK |
                fs.constants.X_OK
            );

            if (directory === denied) {
                throw new Error('EACCES');
            }
        }
    };
}

test('accepts authorized storage directory', () => {
    assert.equal(
        verifyDirectoryIdentity(uploadRoot, mockFilesystem()),
        true
    );
});

test('inspects every directory path component', () => {
    const filesystem = mockFilesystem();

    verifyDirectoryIdentity(uploadRoot, filesystem);

    assert.deepEqual(filesystem.inspected, [
        '/home',
        '/home/southwes',
        '/home/southwes/southwest-staging-storage',
        uploadRoot
    ]);
});

for (const value of [
    null,
    '',
    'uploads',
    '/home/southwes/../uploads'
]) {
    test(`rejects invalid path: ${String(value)}`, () => {
        assert.throws(
            () => verifyDirectoryIdentity(
                value,
                mockFilesystem()
            ),
            /STAGING_INVALID_STORAGE_PATH/
        );
    });
}

test('rejects missing directory', () => {
    assert.throws(
        () => verifyDirectoryIdentity(
            uploadRoot,
            mockFilesystem({ missing: uploadRoot })
        ),
        /STAGING_STORAGE_PATH_UNAVAILABLE/
    );
});

test('rejects symbolic link at storage root', () => {
    assert.throws(
        () => verifyDirectoryIdentity(
            uploadRoot,
            mockFilesystem({ symlink: uploadRoot })
        ),
        /STAGING_STORAGE_SYMLINK_NOT_ALLOWED/
    );
});

test('rejects symbolic link in parent directory', () => {
    assert.throws(
        () => verifyDirectoryIdentity(
            uploadRoot,
            mockFilesystem({
                symlink: '/home/southwes/southwest-staging-storage'
            })
        ),
        /STAGING_STORAGE_SYMLINK_NOT_ALLOWED/
    );
});

test('rejects file instead of directory', () => {
    assert.throws(
        () => verifyDirectoryIdentity(
            uploadRoot,
            mockFilesystem({ nonDirectory: uploadRoot })
        ),
        /STAGING_STORAGE_NOT_DIRECTORY/
    );
});

test('rejects filesystem resolution failure', () => {
    assert.throws(
        () => verifyDirectoryIdentity(
            uploadRoot,
            mockFilesystem({ resolutionFailure: true })
        ),
        /STAGING_STORAGE_RESOLUTION_FAILED/
    );
});

test('rejects resolved production storage path', () => {
    assert.throws(
        () => verifyDirectoryIdentity(
            uploadRoot,
            mockFilesystem({
                resolved: '/home/southwes/southwest-storage/uploads'
            })
        ),
        /STAGING_STORAGE_IDENTITY_MISMATCH/
    );
});

test('rejects insufficient directory permissions', () => {
    assert.throws(
        () => verifyDirectoryIdentity(
            uploadRoot,
            mockFilesystem({ denied: uploadRoot })
        ),
        /STAGING_STORAGE_ACCESS_DENIED/
    );
});

test('verifies both staging storage directories', () => {
    const filesystem = mockFilesystem();

    assert.equal(
        verifyStagingFilesystemIdentity(validEnv, filesystem),
        true
    );

    assert.deepEqual(filesystem.accessed, [
        uploadRoot,
        warrantyRoot
    ]);
});

test('rejects missing warranty storage directory', () => {
    assert.throws(
        () => verifyStagingFilesystemIdentity(
            validEnv,
            mockFilesystem({ missing: warrantyRoot })
        ),
        /STAGING_STORAGE_PATH_UNAVAILABLE/
    );
});

test('rejects invalid configuration before filesystem inspection', () => {
    const filesystem = mockFilesystem();

    assert.throws(
        () => verifyStagingFilesystemIdentity({
            ...validEnv,
            DB_NAME: 'southwes_prod'
        }, filesystem),
        /STAGING_DATABASE_NOT_AUTHORIZED/
    );

    assert.equal(filesystem.inspected.length, 0);
});

test('accepts a real temporary directory', () => {
    const directory = fs.mkdtempSync(
        path.join(
            fs.realpathSync(os.tmpdir()),
            'sw-storage-test-'
        )
    );

    try {
        assert.equal(
            verifyDirectoryIdentity(directory),
            true
        );
    } finally {
        fs.rmSync(directory, {
            recursive: true,
            force: true
        });
    }
});

test('rejects a real temporary symbolic link', () => {
    const directory = fs.mkdtempSync(
        path.join(
            fs.realpathSync(os.tmpdir()),
            'sw-storage-test-'
        )
    );

    try {
        const target = path.join(directory, 'target');
        const link = path.join(directory, 'link');

        fs.mkdirSync(target);
        fs.symlinkSync(target, link, 'dir');

        assert.throws(
            () => verifyDirectoryIdentity(link),
            /STAGING_STORAGE_SYMLINK_NOT_ALLOWED/
        );
    } finally {
        fs.rmSync(directory, {
            recursive: true,
            force: true
        });
    }
});

test('rejects a symlink below an upload subdirectory', () => {
    const filesystem = mockFilesystem();
    filesystem.readdirSync = directory => [{
        name: 'nested',
        isDirectory: () => directory === uploadRoot,
        isSymbolicLink: () => directory.endsWith('/nested')
    }];
    assert.throws(() => verifyStagingFilesystemIdentity(validEnv, filesystem), /STAGING_STORAGE_SYMLINK/);
});
