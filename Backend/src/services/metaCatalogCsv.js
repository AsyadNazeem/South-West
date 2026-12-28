'use strict';

const META_CATALOG_HEADERS = Object.freeze([
    'id',
    'title',
    'description',
    'availability',
    'condition',
    'price',
    'link',
    'image_link',
    'brand',
    'sale_price',
    'sale_price_effective_date',
    'item_group_id',
    'additional_image_link',
    'video[0].url'
]);

function escapeCsvValue(value) {
    if (value === null || value === undefined) {
        return '';
    }

    const text = String(value);

    if (/[",\r\n]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }

    return text;
}

function generateMetaCatalogCsv(products) {
    if (!Array.isArray(products)) {
        throw new TypeError(
            'Meta catalog products must be an array.'
        );
    }

    const rows = [
        META_CATALOG_HEADERS.join(',')
    ];

    for (const product of products) {
        const row = META_CATALOG_HEADERS.map(
            header => escapeCsvValue(product[header])
        );

        rows.push(row.join(','));
    }

    return rows.join('\r\n') + '\r\n';
}

module.exports = {
    META_CATALOG_HEADERS,
    escapeCsvValue,
    generateMetaCatalogCsv
};
