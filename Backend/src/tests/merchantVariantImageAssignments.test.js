'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    validAssignment,
    assignedImage,
    suggestImage
} = require('../services/variantImageAssignments');

const variant = {
    id: 234,
    item_id: 198,
    is_active: true,
    variant_name: 'White Grey'
};

const image = {
    id: 100,
    item_id: 198,
    is_active: true,
    alt_text: 'White Gray gaming mouse'
};

const assignment = {
    variant_id: 234,
    image_id: 100
};

test('accepts active same-product image', () => {
    assert.equal(validAssignment(variant, image), true);
});

test('rejects cross-product assignment', () => {
    assert.equal(validAssignment(variant, {
        ...image, item_id: 999
    }), false);
});

test('rejects inactive image', () => {
    assert.equal(validAssignment(variant, {
        ...image, is_active: false
    }), false);
});

test('rejects inactive variant', () => {
    assert.equal(validAssignment({
        ...variant, is_active: false
    }, image), false);
});

test('rejects missing image', () => {
    assert.equal(validAssignment(variant, null), false);
});

test('rejects invalid image identity', () => {
    assert.equal(validAssignment(variant, {
        ...image, id: 'invalid'
    }), false);
});

test('resolves verified assignment', () => {
    assert.deepEqual(
        assignedImage(variant, assignment, [image]),
        image
    );
});

test('missing assignment remains unverified', () => {
    assert.equal(
        assignedImage(variant, null, [image]),
        null
    );
});

test('deleted image remains unverified', () => {
    assert.equal(
        assignedImage(variant, assignment, []),
        null
    );
});

test('assignment for another variant rejected', () => {
    assert.equal(assignedImage(variant, {
        ...assignment, variant_id: 999
    }, [image]), null);
});

test('suggests exact color match including grey alias', () => {
    assert.deepEqual(
        suggestImage(variant, [image]),
        image
    );
});

test('ambiguous image suggestions rejected', () => {
    assert.equal(suggestImage(variant, [
        image, {...image, id: 101}
    ]), null);
});

test('partial color match rejected', () => {
    assert.equal(suggestImage(variant, [{
        ...image, alt_text: 'White mouse'
    }]), null);
});

test('conflicting color match rejected', () => {
    assert.equal(suggestImage(variant, [{
        ...image, alt_text: 'White Gray Black mouse'
    }]), null);
});

test('suggestions never create verified assignments', () => {
    assert.ok(suggestImage(variant, [image]));

    assert.equal(
        assignedImage(variant, null, [image]),
        null
    );
});

test('same gallery image may serve compatible variants', () => {
    assert.equal(validAssignment({
        ...variant, id: 235
    }, image), true);
});
