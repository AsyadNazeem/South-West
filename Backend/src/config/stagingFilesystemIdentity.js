'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {
    STAGING_RUNTIME,
    assertStagingRuntimeConfiguration
} = require('./stagingEnvironment');

function verifyDirectoryIdentity(directory, filesystem = fs) {
    if (
        typeof directory !== 'string' ||
        !path.isAbsolute(directory) ||
        path.normalize(directory) !== directory
    ) {
        throw new Error('STAGING_INVALID_STORAGE_PATH');
    }

    const root = path.parse(directory).root;
    const segments = directory.slice(root.length)
        .split(path.sep)
        .filter(Boolean);

    let current = root;

    for (const segment of segments) {
        current = path.join(current, segment);

        let stats;

        try {
            stats = filesystem.lstatSync(current);
        } catch {
            throw new Error('STAGING_STORAGE_PATH_UNAVAILABLE');
        }

        if (stats.isSymbolicLink()) {
            throw new Error('STAGING_STORAGE_SYMLINK_NOT_ALLOWED');
        }

        if (!stats.isDirectory()) {
            throw new Error('STAGING_STORAGE_NOT_DIRECTORY');
        }
    }

    let resolved;

    try {
        resolved = filesystem.realpathSync(directory);
    } catch {
        throw new Error('STAGING_STORAGE_RESOLUTION_FAILED');
    }

    if (resolved !== directory) {
        throw new Error('STAGING_STORAGE_IDENTITY_MISMATCH');
    }

    try {
        filesystem.accessSync(
            directory,
            fs.constants.R_OK |
            fs.constants.W_OK |
            fs.constants.X_OK
        );
    } catch {
        throw new Error('STAGING_STORAGE_ACCESS_DENIED');
    }

    return true;
}

function rejectNestedLinks(directory, filesystem) {
    for (const entry of filesystem.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) throw new Error('STAGING_STORAGE_SYMLINK_NOT_ALLOWED');
        if (entry.isDirectory()) rejectNestedLinks(path.join(directory, entry.name), filesystem);
    }
}

function verifyStagingFilesystemIdentity(
    env = process.env,
    filesystem = fs
) {
    assertStagingRuntimeConfiguration(env);

    verifyDirectoryIdentity(
        STAGING_RUNTIME.uploadRoot,
        filesystem
    );

    verifyDirectoryIdentity(
        STAGING_RUNTIME.warrantyStorage,
        filesystem
    );

    rejectNestedLinks(STAGING_RUNTIME.uploadRoot, filesystem);
    rejectNestedLinks(STAGING_RUNTIME.warrantyStorage, filesystem);
    return true;
}

module.exports = {
    verifyDirectoryIdentity,
    verifyStagingFilesystemIdentity
};
