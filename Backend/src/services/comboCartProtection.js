'use strict';

const COMBO_CHECKOUT_BLOCKED = 'Remove combo offers before proceeding to checkout. Combo checkout is not available yet.';
const isComboEntry = entry => entry?.type === 'combo';

function splitGuestCart(value) {
    if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch { value = null; }
    }
    if (!Array.isArray(value)) return { ordinary: null, combos: [] };
    return { ordinary: value.filter(entry => !isComboEntry(entry)), combos: value.filter(isComboEntry) };
}

async function registeredCartHasCombos(models, cartId, transaction) {
    if (!models.ComboCartLine || !cartId) return false;
    try {
        return Boolean(await models.ComboCartLine.count({ where: { cart_id: cartId }, transaction }));
    } catch (error) {
        // An application database without the additive migration cannot contain registered combo lines.
        if (error.original?.code === 'ER_NO_SUCH_TABLE' && /\.cart_combo_lines'/.test(error.original.sqlMessage)) return false;
        throw error;
    }
}

module.exports = { COMBO_CHECKOUT_BLOCKED, splitGuestCart, registeredCartHasCombos };
