'use strict';

// items.shipping_weight is DECIMAL(10,3). One milligram is the
// smallest physical increment representable across both stored units.
function parseWeight(value, unit) {
    if (!['number', 'string'].includes(typeof value)) return null;
    const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(String(value).trim());
    const normalizedUnit = typeof unit === 'string' && unit.trim().toLowerCase();
    if (!match || !['kg', 'g'].includes(normalizedUnit)) return null;
    const whole = Number(match[1]);
    if (whole > 9999999) return null;
    const thousandths = whole * 1000 + Number((match[2] || '').padEnd(3, '0'));
    if (!thousandths) return null;
    return {
        value: thousandths / 1000,
        unit: normalizedUnit,
        milligrams: thousandths * (normalizedUnit === 'kg' ? 1000 : 1)
    };
}

function addLineWeight(total, milligrams, quantity) {
    if (
        !Number.isSafeInteger(total) || total < 0 ||
        !Number.isSafeInteger(milligrams) || milligrams <= 0
    ) {
        throw new RangeError('Invalid shipment weight.');
    }
    const result = total + milligrams * quantity;
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || !Number.isSafeInteger(result)) {
        throw new RangeError('Invalid shipment weight or quantity.');
    }
    return result;
}

function billableKilograms(milligrams) {
    if (!Number.isSafeInteger(milligrams) || milligrams < 0) throw new RangeError('Invalid shipment weight.');
    return Math.max(1, Number((BigInt(milligrams) + 999999n) / 1000000n));
}

module.exports = { parseWeight, addLineWeight, billableKilograms };
