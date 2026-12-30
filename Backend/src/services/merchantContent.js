'use strict';

function merchantText(value, limit) {
    if (typeof value !== 'string') return '';

    const entities = {
        amp: '&',
        lt: '<',
        gt: '>',
        quot: '"',
        apos: "'",
        nbsp: ' ',
        ndash: '\u2013',
        times: '\u00d7',
        bull: '\u2022',
        deg: '\u00b0'
    };

    let text = value
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
            if (entity.startsWith('#')) {
                const hex = entity[1].toLowerCase() === 'x';
                const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);

                if (!Number.isInteger(code) ||
                    code < 32 ||
                    code > 0x10ffff ||
                    (code >= 0xd800 && code <= 0xdfff)) return ' ';

                return String.fromCodePoint(code);
            }

            return Object.hasOwn(entities, entity.toLowerCase())
                ? entities[entity.toLowerCase()]
                : match;
        });

    text = text
        .replace(/<[^>]*>/g, ' ')
        .replace(/[<>]/g, ' ')
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    return Array.from(text).slice(0, limit).join('').trim();
}

function reconciliationReport(rows, previous) {
    const catalog = new Map();

    for (const row of rows) {
        if (catalog.has(row.offerId)) {
            throw new Error('Duplicate Merchant catalog offer identity');
        }

        catalog.set(row.offerId, row);
    }

    const review = [];

    for (const prior of previous) {
        // A failed later update may still have an older live offer.
        if (!prior.submitted_at) continue;

        const current = catalog.get(prior.offer_id);

        if (!current) {
            review.push({
                offerId: prior.offer_id,
                reason: 'PREVIOUS_OFFER_NOT_IN_CATALOG',
                action: 'MANUAL_REVIEW_REQUIRED'
            });
        } else if (!current.payload || current.reasons.length) {
            review.push({
                offerId: prior.offer_id,
                reason: 'PREVIOUS_OFFER_NOW_INELIGIBLE',
                exclusions: current.reasons.map(reason => reason.code),
                action: 'MANUAL_REVIEW_REQUIRED'
            });
        }
    }

    return {
        reviewRequired: review.length,
        automaticDeletion: false,
        offers: review
    };
}


function reviewDetails(row) {
    const {item,variant,review,price}=row;

    const validPrice =
        price?.currency==='LKR' &&
        price?.payment_method==='cash' &&
        Number.isFinite(price.final_price) &&
        price.final_price>0;

    const stock = Number(row.stock);

    return {
        item_id:String(item.id),
        variant_id:String(variant.id),
        item_code:item.item_code || null,
        product_name:merchantText(item.item_name,150),
        variant_name:merchantText(variant.variant_name,150),
        sku:variant.variant_sku || null,
        brand:row.brand || null,
        product_active:Number(item.is_active)===1,
        variant_active:Number(variant.is_active)===1,
        condition:item.condition || null,
        currency:'LKR',
        cod_price:validPrice ? price.final_price : null,
        available_quantity:
            Number.isSafeInteger(stock) && stock>=0
                ? stock
                : null,
        shipping_weight_verified:
            item.shipping_weight_verified === true ||
            item.shipping_weight_verified === 1,
        shipping_weight:item.shipping_weight ?? null,
        shipping_weight_unit:item.shipping_weight_unit ?? null,
        image_count:Array.isArray(row.images)
            ? row.images.length
            : 0,
        verified_identifiers:{
            gtin:review?.gtin || null,
            mpn:review?.mpn || null
        },
        verified_dimensions:review?.dimensions || {},
        verification_evidence:review?.evidence || '',
        identifier_review_present:Boolean(review)
    };
}

module.exports = {merchantText,reconciliationReport,reviewDetails};
