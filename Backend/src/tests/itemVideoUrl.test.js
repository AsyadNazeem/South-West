'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const calls = [];

class MockModel {
    static init(attributes) {
        this.attributes = attributes;
    }

    static belongsTo() {}
}

const sequelizePath = require.resolve('sequelize');
const fileStoragePath = require.resolve('../utils/fileStorage');
const videoStoragePath = require.resolve('../services/videoR2StorageService');

require.cache[sequelizePath] = {
    id: sequelizePath,
    filename: sequelizePath,
    loaded: true,
    exports: { Model: MockModel }
};

require.cache[fileStoragePath] = {
    id: fileStoragePath,
    filename: fileStoragePath,
    loaded: true,
    exports: {
        buildFileUrl: key => {
            calls.push(['local', key]);
            return `https://api.southwest.lk/uploads/${key}`;
        }
    }
};

require.cache[videoStoragePath] = {
    id: videoStoragePath,
    filename: videoStoragePath,
    loaded: true,
    exports: {
        buildVideoPublicUrl: key => {
            calls.push(['r2', key]);
            return `https://cdn.southwest.lk/${key}`;
        }
    }
};

const DataTypes = {
    BIGINT: { UNSIGNED: 'BIGINT_UNSIGNED' },
    STRING: length => `STRING_${length}`,
    INTEGER: { UNSIGNED: 'INTEGER_UNSIGNED' },
    BOOLEAN: 'BOOLEAN',
    VIRTUAL: 'VIRTUAL',
    DATE: 'DATE'
};

const defineItemVideo = require('../models/ItemVideo');
const ItemVideo = defineItemVideo({}, DataTypes);

const urlGetter = ItemVideo.attributes.url.get;

function getUrl(storageDriver, filePath) {
    return urlGetter.call({
        getDataValue(field) {
            if (field === 'file_path') return filePath;
            if (field === 'storage_driver') return storageDriver;
            return undefined;
        }
    });
}

test('local video rows use the local uploads URL builder', () => {
    calls.length = 0;

    const key = 'items/videos/12345678-1234-1234-1234-123456789012.webm';

    assert.equal(
        getUrl('local', key),
        `https://api.southwest.lk/uploads/${key}`
    );

    assert.deepEqual(calls, [['local', key]]);
});

test('R2 video rows use the R2 public URL builder', () => {
    calls.length = 0;

    const key = 'items/videos/12345678-1234-1234-1234-123456789012.webm';

    assert.equal(
        getUrl('r2', key),
        `https://cdn.southwest.lk/${key}`
    );

    assert.deepEqual(calls, [['r2', key]]);
});

test('unknown storage drivers retain local URL compatibility', () => {
    calls.length = 0;

    const key = 'items/videos/12345678-1234-1234-1234-123456789012.webm';

    assert.equal(
        getUrl('unknown', key),
        `https://api.southwest.lk/uploads/${key}`
    );

    assert.deepEqual(calls, [['local', key]]);
});
