'use strict';

function amountMinorUnits(amount) {
    if (typeof amount !== 'string' || amount.length > 64 || !/^\d+(?:\.\d{1,2})?$/.test(amount)) {
        throw new TypeError('Invalid payment amount');
    }
    const [whole, fraction = ''] = amount.split('.');
    const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    if (minor === 0n) throw new TypeError('Invalid payment amount');
    return minor;
}

module.exports = { amountMinorUnits };
