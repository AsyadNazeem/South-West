'use strict';
function catalogId(value) {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
    if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value) || BigInt(value)>18446744073709551615n) return null;
    return Number.isSafeInteger(Number(value)) ? Number(value) : value;
}
module.exports={catalogId};
