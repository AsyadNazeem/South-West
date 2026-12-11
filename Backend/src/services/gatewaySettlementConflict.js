'use strict';

const constraints = Object.freeze({
    payment: Object.freeze({
        uq_gateway_order_ref:
            'DUPLICATE_PROVIDER_ORDER_REFERENCE',
        uq_gateway_transaction:
            'DUPLICATE_PROVIDER_TRANSACTION_REFERENCE'
    }),
    refund: Object.freeze({
        uq_gateway_refund_tx:
            'DUPLICATE_PROVIDER_REFUND_REFERENCE'
    })
});

function settlementConflictReason(error, kind) {
    if (!Object.hasOwn(constraints, kind)) {
        return null;
    }

    const cause = error?.original || error?.parent;

    if (
        !cause ||
        cause.code !== 'ER_DUP_ENTRY' ||
        Number(cause.errno) !== 1062
    ) {
        return null;
    }

    const message = cause.sqlMessage || cause.message;

    if (typeof message !== 'string') {
        return null;
    }

    const match = message.match(
        /\bfor key ['`"](?:[A-Za-z0-9_]+\.)*([A-Za-z0-9_]+)['`"]\s*$/i
    );

    if (!match) {
        return null;
    }

    const key = match[1];

    return Object.hasOwn(constraints[kind], key)
        ? constraints[kind][key]
        : null;
}

async function runSettlementWithConflictRecovery({
    kind,
    digest,
    sequelize,
    execute,
    persistReconciliation
}) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            // The managed transaction must finish rolling back
            // before reconciliation begins.
            return await sequelize.transaction(execute);
        } catch (error) {
            const cause = error?.original || error?.parent;
            const deadlock = cause?.code === 'ER_LOCK_DEADLOCK' && Number(cause.errno) === 1213;
            if (deadlock && attempt === 0) continue;
            const reason = deadlock ? 'SETTLEMENT_DEADLOCK' : settlementConflictReason(
                error,
                kind
            );

            if (!reason) {
                throw error;
            }

            return sequelize.transaction(transaction =>
                persistReconciliation(
                    digest,
                    {
                        status: 'needs_reconciliation',
                        reason
                    },
                    transaction
                )
            );
        }
    }
}

module.exports = {
    settlementConflictReason,
    runSettlementWithConflictRecovery
};
