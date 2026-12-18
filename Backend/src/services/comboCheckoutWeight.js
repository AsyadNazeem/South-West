'use strict';

const { parseWeight } = require('./shippingWeight');

function parsePackagingWeight(value, unit) {
    if (['kg', 'g'].includes(unit) && ['string', 'number'].includes(typeof value) && /^0+(?:\.0{1,3})?$/.test(String(value))) {
        return { value: 0, unit, milligrams: 0 };
    }
    return parseWeight(value, unit);
}

module.exports = { parsePackagingWeight };
