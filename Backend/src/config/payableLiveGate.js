'use strict';

const { productionDatabaseConfigured } =
    require('./payableLiveDatabaseIdentity');

function payableLiveCheckoutEnabled(env = process.env) {
    if (!productionDatabaseConfigured(env) ||
        !payableLiveSettlementEnabled(env)) {
        return false;
    }

    // Live checkout remains blocked pending release acceptance.
    return false;
}

function payableLiveSettlementEnabled(env = process.env) {
    // Live financial processing requires independent acceptance.
    return false;
}

module.exports = {
    payableLiveCheckoutEnabled,
    payableLiveSettlementEnabled
};
