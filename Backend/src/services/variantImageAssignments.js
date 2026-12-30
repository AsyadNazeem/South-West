'use strict';

const {catalogId} = require('../utils/catalogId');

function active(value) {
    return value === true || value === 1 || value === '1';
}

function validAssignment(variant, image) {
    return Boolean(
        variant &&
        image &&
        catalogId(variant.id) &&
        catalogId(image.id) &&
        catalogId(variant.item_id) &&
        catalogId(image.item_id) &&
        String(variant.item_id) === String(image.item_id) &&
        active(variant.is_active) &&
        active(image.is_active)
    );
}

function assignedImage(variant, assignment, images) {
    if (!variant || !assignment || !Array.isArray(images)) {
        return null;
    }

    if (
        String(assignment.variant_id) !== String(variant.id) ||
        !catalogId(assignment.image_id)
    ) {
        return null;
    }

    const image = images.find(row =>
        String(row.id) === String(assignment.image_id)
    );

    return validAssignment(variant, image) ? image : null;
}

function tokens(value) {
    return String(value || '')
        .toLowerCase()
        .replace(/\bgrey\b/g, 'gray')
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
}

function suggestImage(variant, images) {
    if (!variant || !Array.isArray(images)) return null;

    const colors = new Set([
        'black', 'white', 'gray', 'blue', 'red',
        'green', 'yellow', 'pink', 'purple',
        'orange', 'brown', 'silver', 'gold',
        'beige', 'navy', 'clear'
    ]);

    const requested = [...new Set(
        tokens(variant.variant_name)
            .filter(token => colors.has(token))
    )].sort();

    if (!requested.length) return null;

    const candidates = images.filter(image => {
        if (!validAssignment(variant, image)) return false;

        const detected = [...new Set(
            tokens(image.alt_text)
                .filter(token => colors.has(token))
        )].sort();

        return JSON.stringify(detected) ===
            JSON.stringify(requested);
    });

    // Suggestions are never treated as verified assignments.
    return candidates.length === 1 ? candidates[0] : null;
}

module.exports = {
    validAssignment,
    assignedImage,
    suggestImage
};
