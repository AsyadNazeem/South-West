'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    expandCampaignCategories
} = require('../utils/campaignCategoryHierarchy');

const categories = [
    { id: 1, parent_id: null },
    { id: 2, parent_id: 1 },
    { id: 3, parent_id: 1 },
    { id: 4, parent_id: 2 },
    { id: 5, parent_id: 4 },
    { id: 6, parent_id: null },
    { id: 7, parent_id: 6 }
];

function expand(ids, tree = categories) {
    return expandCampaignCategories(
        ids.map(category_id => ({ category_id })),
        tree
    ).map(row => row.category_id).sort();
}

test('Parent category includes all descendants', () => {
    assert.deepEqual(
        expand([1]),
        ['1', '2', '3', '4', '5']
    );
});

test('Subcategory includes only its own descendants', () => {
    assert.deepEqual(
        expand([2]),
        ['2', '4', '5']
    );
});

test('Leaf category remains eligible', () => {
    assert.deepEqual(expand([5]), ['5']);
});

test('Parent and child selection does not duplicate IDs', () => {
    assert.deepEqual(
        expand([1, 2, 4]),
        ['1', '2', '3', '4', '5']
    );
});

test('Multiple independent categories are supported', () => {
    assert.deepEqual(
        expand([2, 6]),
        ['2', '4', '5', '6', '7']
    );
});

test('Unrelated categories are excluded', () => {
    assert.equal(expand([1]).includes('6'), false);
    assert.equal(expand([1]).includes('7'), false);
});

test('Empty category selection stays empty', () => {
    assert.deepEqual(expand([]), []);
});

test('Numeric and string IDs match consistently', () => {
    assert.deepEqual(expand(['2']), ['2', '4', '5']);
});

test('Category cycles cannot cause infinite loops', () => {
    const cyclic = [
        { id: 1, parent_id: 3 },
        { id: 2, parent_id: 1 },
        { id: 3, parent_id: 2 }
    ];

    assert.deepEqual(
        expand([1], cyclic),
        ['1', '2', '3']
    );
});

test('New descendants are automatically included', () => {
    const updated = [
        ...categories,
        { id: 8, parent_id: 5 }
    ];

    assert.deepEqual(
        expand([1], updated),
        ['1', '2', '3', '4', '5', '8']
    );
});

test('Large BIGINT category IDs retain precision', () => {
    const tree = [
        { id: '9007199254740993', parent_id: null },
        {
            id: '9007199254740994',
            parent_id: '9007199254740993'
        }
    ];

    assert.deepEqual(
        expand(['9007199254740993'], tree),
        ['9007199254740993', '9007199254740994']
    );
});
