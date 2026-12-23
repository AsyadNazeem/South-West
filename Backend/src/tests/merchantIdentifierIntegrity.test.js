'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');

const {
    validEvidenceFile,
    validModelField
} = require('../../scripts/merchant-identifier-verify');

const {
    trustedSource
} = require('../services/merchantIdentifierSources');

function hash(value) {
    return createHash('sha256')
        .update(value)
        .digest('hex');
}

function fixture(t) {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'merchant-evidence-')
    );

    t.after(() => fs.rmSync(directory, {
        recursive: true,
        force: true
    }));

    const sourceUrl =
        'https://www.ldnio.com/product/sc10610.html';

    const html = Buffer.from(
        '<h1>SC10610 Power Socket</h1>' +
        '<p>Model: SC10610</p>'
    );

    const filename = path.join(
        directory,
        hash(sourceUrl) + '.html'
    );

    fs.writeFileSync(filename, html);

    return {
        directory,
        filename,
        page: {
            sourceUrl,
            sha256: hash(html)
        }
    };
}

test('accepts unchanged evidence HTML', t => {
    const f = fixture(t);

    assert.equal(
        validEvidenceFile(f.page, f.directory),
        true
    );
});

test('rejects modified evidence HTML', t => {
    const f = fixture(t);

    fs.appendFileSync(f.filename, 'modified');

    assert.equal(
        validEvidenceFile(f.page, f.directory),
        false
    );
});

test('rejects missing evidence HTML', t => {
    const f = fixture(t);

    fs.unlinkSync(f.filename);

    assert.equal(
        validEvidenceFile(f.page, f.directory),
        false
    );
});

test('rejects incorrect evidence hash', t => {
    const f = fixture(t);

    f.page.sha256 = '0'.repeat(64);

    assert.equal(
        validEvidenceFile(f.page, f.directory),
        false
    );
});

test('rejects symbolic link evidence', t => {
    const f = fixture(t);

    const target = f.filename + '.original';

    fs.renameSync(f.filename, target);
    fs.symlinkSync(target, f.filename);

    assert.equal(
        validEvidenceFile(f.page, f.directory),
        false
    );
});

test('rejects empty evidence HTML', t => {
    const f = fixture(t);

    fs.writeFileSync(f.filename, '');
    f.page.sha256 = hash('');

    assert.equal(
        validEvidenceFile(f.page, f.directory),
        false
    );
});

test('rejects oversized evidence HTML', t => {
    const f = fixture(t);

    const content = Buffer.alloc(
        4 * 1024 * 1024 + 1
    );

    fs.writeFileSync(f.filename, content);
    f.page.sha256 = hash(content);

    assert.equal(
        validEvidenceFile(f.page, f.directory),
        false
    );
});

test('accepts exact labelled manufacturer model', () => {
    assert.equal(
        validModelField(
            ['Model: SC10610'],
            'SC10610'
        ),
        true
    );
});

test('accepts normalized model field', () => {
    assert.equal(
        validModelField(
            ['Model No.: sc10610'],
            'SC10610'
        ),
        true
    );
});

test('rejects partial model matches', () => {
    for (const field of [
        'Model: SC1061',
        'Model: SC10610A',
        'Model: SC10610 PRO'
    ]) {
        assert.equal(
            validModelField([field], 'SC10610'),
            false
        );
    }
});

test('rejects unlabelled model mentions', () => {
    assert.equal(
        validModelField(
            ['Compatible with SC10610'],
            'SC10610'
        ),
        false
    );
});

test('rejects missing model fields', () => {
    for (const fields of [null, undefined, [], {}]) {
        assert.equal(
            validModelField(fields, 'SC10610'),
            false
        );
    }
});

test('rejects deceptive manufacturer hostname', () => {
    assert.equal(
        trustedSource(
            'LDNIO',
            'https://www.ldnio.com.example.org/product/sc10610.html'
        ),
        null
    );
});
