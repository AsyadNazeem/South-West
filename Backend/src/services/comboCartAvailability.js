'use strict';

// Each unit consumes a complete set of allocations at one location.
// Try alternative splits when a flexible configuration shares allocations
// with less flexible ones. Refuse demand that exceeds the search budget.
function canFulfilComboCart(stock, lines) {
    const capacity = new Map();
    const locations = new Set();
    for (const row of stock) {
        const location = String(row.location_id);
        locations.add(location);
        capacity.set(location + ':' + row.eligible_id, Number(row.available_quantity));
    }

    const demand = lines.map(({ eligibleIds, quantity }) => ({
        quantity,
        choices: [...locations].map(location => eligibleIds.map(id => location + ':' + id))
            .filter(keys => keys.every(key => capacity.get(key) > 0))
    })).sort((a, b) => a.choices.length - b.choices.length);

    let budget = 50000;
    const maximum = keys => Math.min(...keys.map(key => capacity.get(key)));
    function placeLine(index) {
        if (index === demand.length) return true;
        const { choices, quantity } = demand[index];
        const suffixMax = Array(choices.length + 1).fill(0);
        for (let slot = choices.length - 1; slot >= 0; slot--) {
            suffixMax[slot] = suffixMax[slot + 1] + maximum(choices[slot]);
        }
        function distribute(slot, left) {
            if (--budget < 0) return false;
            if (!left) return placeLine(index + 1);
            if (left > suffixMax[slot]) return false;
            const keys = choices[slot];
            const minimum = Math.max(0, left - suffixMax[slot + 1]);
            for (let use = Math.min(left, maximum(keys)); use >= minimum && budget >= 0; use--) {
                for (const key of keys) capacity.set(key, capacity.get(key) - use);
                const success = distribute(slot + 1, left - use);
                for (const key of keys) capacity.set(key, capacity.get(key) + use);
                if (success) return true;
            }
            return false;
        }
        return distribute(0, quantity);
    }

    return placeLine(0);
}

module.exports = { canFulfilComboCart };
