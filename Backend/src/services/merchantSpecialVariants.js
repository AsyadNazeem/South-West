'use strict';

const BATTERIES = {
    '4': {model: 'YP98', type: 'AAA'},
    '5': {model: 'YP88', type: 'AA'}
};

function batteryDetails(item, variant) {
    const config = BATTERIES[String(item?.id)];

    if (!config) return null;

    const product = String(item.item_name || '');
    const name = String(variant?.variant_name || '').trim();

    if (!new RegExp(
        `^Yesido\\s+${config.model}\\s+${config.type}\\b`,
        'i'
    ).test(product)) return null;

    const match = name.match(new RegExp(
        `^${config.model}\\s*-\\s*(1|4)\\s*pcs?$`,
        'i'
    ));

    if (!match) return null;

    const quantity = Number(match[1]);

    return {
        quantity,
        description:
            `Yesido ${config.model} ${config.type} ` +
            `rechargeable battery. ` +
            (quantity === 1
                ? 'Contains one battery.'
                : 'Contains four batteries in the manufacturer pack.')
    };
}

function specialVariantGroup(item, variants) {
    const itemId = String(item?.id);
    const product = String(item?.item_name || '');

    if (!Array.isArray(variants) || variants.length < 2) {
        return null;
    }

    const battery = Object.hasOwn(BATTERIES, itemId);

    const phoneCase =
        ['292', '293'].includes(itemId) &&
        /^WiWU\b.*\bPhone Case\b/i.test(product);

    if (!battery && !phoneCase) return null;

    const result = new Map();
    const seen = new Set();

    for (const variant of variants) {
        const id = String(variant.id);
        let option;

        if (!/^[1-9][0-9]*$/.test(id) || result.has(id)) {
            return null;
        }

        if (battery) {
            const details = batteryDetails(item, variant);

            if (!details) return null;

            option = {
                name: 'Pack quantity',
                value: String(details.quantity)
            };
        } else {
            const match = String(variant.variant_name || '')
                .trim()
                .match(/^i\s*phone\s*(17|18)\s*pro\s*(max)?$/i);

            if (!match) return null;

            option = {
                name: 'Compatible phone model',
                value: `iPhone ${match[1]} Pro` +
                    (match[2] ? ' Max' : '')
            };
        }

        if (seen.has(option.value)) return null;

        seen.add(option.value);

        result.set(id, {
            variantOptions: [option]
        });
    }

    return result;
}

function isThirdPartyAppleCase(item, brand) {
    return ['200','201','202','203','204','205','206']
        .includes(String(item?.id)) &&
        /^Apple\s+iPhone\b.*\bSilicone\s+Case$/i.test(
            String(item?.item_name || '').trim()
        ) &&
        String(brand || '').trim().toLowerCase() === 'apple';
}

module.exports = {
    isThirdPartyAppleCase,
    batteryDetails,
    specialVariantGroup
};
