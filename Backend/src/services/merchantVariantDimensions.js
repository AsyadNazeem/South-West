'use strict';

const COLORS = new Set([
    'black', 'white', 'gray', 'grey',
    'blue', 'red', 'green', 'yellow',
    'pink', 'brown', 'maroon', 'purple',
    'orange', 'beige', 'silver', 'gold'
]);

function inferDimensions(item, variant) {
    const product = String(item?.item_name || '').trim();
    const name = String(variant?.variant_name || '').trim();

    if (!product || !name) return null;

    // Explicit cable length, not inferred from model numbers.
    if (/\bcable\b/i.test(product)) {
        const match = name.match(
            /(?:^|[\s-])(\d+(?:\.\d+)?)\s*m$/i
        );

        if (match) {
            const length = Number(match[1]);

            if (length > 0 && length <= 100) {
                return {size: `${length} m`};
            }
        }
    }

    // Explicit mouse colour, including multi-colour designs.
    if (/\bmouse\b/i.test(product)) {
        const match = name.match(
            /(?:^|\s)([a-z]+(?:\/[a-z]+){0,2})$/i
        );

        if (match) {
            const colors = match[1]
                .toLowerCase()
                .split('/');

            if (colors.every(c => COLORS.has(c))) {
                return {
                    color: colors.map(c =>
                        c === 'grey' ? 'gray' : c
                    ).join('/')
                };
            }
        }
    }

    return null;
}


function inferPhoneCaseGroup(item, variants) {
    const product = String(item?.item_name || '').trim();

    if (!/^Apple\s+iPhone\b.*\bSilicone\s+Case$/i.test(product)) {
        return null;
    }

    if (!Array.isArray(variants) || variants.length < 2) {
        return null;
    }

    const result = new Map();
    const seen = new Set();

    for (const variant of variants) {
        const name = String(variant.variant_name || '').trim();

        const match = name.match(
            /^i\s*phone\s*(\d{2})\s*(pro\s*max|pro|air|plus|mini)?\s*([a-z]+)$/i
        );

        if (!match) return null;

        const generation = match[1];

        const model = (match[2] || 'standard')
            .toLowerCase()
            .replace(/\s+/g, '');

        let color = match[3].toLowerCase();

        if (!COLORS.has(color)) return null;

        if (color === 'grey') color = 'gray';

        const suffix = `iphone-${generation}-${model}`;
        const identity = `${suffix}:${color}`;

        if (seen.has(identity)) return null;

        seen.add(identity);

        result.set(String(variant.id), {
            dimensions: {color},
            groupSuffix: suffix
        });
    }

    return result;
}


function inferTechnicalGroup(item, variants) {
    const special = require('./merchantSpecialVariants')
        .specialVariantGroup(item, variants);

    if (special) return special;

    const supportedItems = new Set([
        '57','58','59',
        '64','65','66','67','68','69',
        '138','139','166',
        '176','177','178','179',
        '187','188','189','190','191',
        '192','193','194','261'
    ]);

    if (!supportedItems.has(String(item?.id))) {
        return null;
    }

    const product = String(item?.item_name || '').trim();

    // Restrict automatic technical options to relevant categories.
    if (!/\b(cable|ram|memory|headset|charger|mouse|adapter)\b/i.test(product)) {
        return null;
    }

    if (!Array.isArray(variants) || variants.length < 2) {
        return null;
    }

    const result = new Map();
    const seen = new Set();

    for (const variant of variants) {
        const id = String(variant.id);
        const name = String(variant.variant_name || '').trim();

        if (!/^[1-9]\d*$/.test(id) ||
            !name ||
            name.length > 100 ||
            result.has(id)) {
            return null;
        }

        const normalized = name.toLowerCase()
            .replace(/\s+/g, ' ');

        if (seen.has(normalized)) return null;

        seen.add(normalized);

        // Preserve the actual catalogue label.
        // Never guess technical specifications.
        result.set(id, {
            variantOptions: [
                {name: 'Model', value: name}
            ]
        });
    }

    return result;
}

function inferGroup(item, variants) {
    if (!Array.isArray(variants) || variants.length < 2) {
        return null;
    }

    const rows = variants.map(variant => ({
        id: String(variant.id),
        dimensions: inferDimensions(item, variant)
    }));

    if (rows.some(row => !row.dimensions)) {
        return null;
    }

    const keys = JSON.stringify(
        Object.keys(rows[0].dimensions).sort()
    );

    if (rows.some(row =>
        JSON.stringify(
            Object.keys(row.dimensions).sort()
        ) !== keys
    )) {
        return null;
    }

    const unique = new Set(
        rows.map(row => JSON.stringify(row.dimensions))
    );

    if (unique.size !== rows.length) {
        return null;
    }

    return new Map(
        rows.map(row => [row.id, row.dimensions])
    );
}

module.exports = {
    inferDimensions,
    inferGroup,
    inferPhoneCaseGroup,
    inferTechnicalGroup
};
