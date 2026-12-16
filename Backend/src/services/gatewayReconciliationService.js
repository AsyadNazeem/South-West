'use strict';

const { QueryTypes } = require('sequelize');

const {
    assertDisposableDatabase,
    isolatedLiveAllowed
} = require('./gatewayDisposableDatabase');

const evidenceTables = Object.freeze({
    payment: 'gateway_payment_evidence',
    refund: 'gateway_refund_evidence'
});

function unavailable() {
    return Object.assign(
        new Error('Reconciliation unavailable'),
        { code: 'RECONCILIATION_UNAVAILABLE' }
    );
}

function validDigest(value) {
    return typeof value === 'string' &&
        /^[a-f0-9]{64}$/.test(value);
}

function validReason(value) {
    return typeof value === 'string' &&
        /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
}

function createGatewayReconciliation({
    sequelize,
    enabled = false,
    environment = 'sandbox',
    env = {},
    simulateLive = false,
    now = Date.now
} = {}) {
    const isolatedLive =
        environment === 'live' &&
        isolatedLiveAllowed(env, simulateLive);

    const actualLive = environment === 'live' && !simulateLive &&
        require('../config/payableLiveGate').payableLiveSettlementEnabled(env);

    if (
        (simulateLive && !isolatedLive) ||
        enabled !== true ||
        !sequelize ||
        typeof sequelize.query !== 'function' ||
        (environment !== 'sandbox' && !isolatedLive && !actualLive) ||
        typeof now !== 'function'
    ) {
        throw unavailable();
    }

    async function record({
        kind,
        digest,
        reason,
        transaction
    } = {}) {
        if (
            !Object.hasOwn(evidenceTables, kind) ||
            (environment === 'live' && kind !== 'payment') ||
            !validDigest(digest) ||
            !validReason(reason) ||
            !transaction ||
            transaction.finished
        ) {
            throw unavailable();
        }

        const table = evidenceTables[kind];

        try {
            if (isolatedLive) {
                await assertDisposableDatabase(sequelize, transaction);
            } else if (actualLive) {
                if (!require('../config/payableLiveGate').payableLiveSettlementEnabled(env)) {
                    throw unavailable();
                }
                await require('../config/payableLiveDatabaseIdentity')
                    .verifyPayableLiveDatabaseIdentity(sequelize, env, transaction);
            }

            const timestamp = new Date(now());

            if (!Number.isFinite(timestamp.getTime())) {
                throw unavailable();
            }

            const rows = await sequelize.query(`
                SELECT id
                FROM ${table}
                WHERE provider = 'payable'
                  AND environment = :environment
                  AND event_digest = :digest
                LIMIT 1
                FOR UPDATE
            `, {
                replacements: {
                    environment,
                    digest
                },
                type: QueryTypes.SELECT,
                transaction,
                logging: false
            });

            if (!Array.isArray(rows) || rows.length !== 1) {
                throw unavailable();
            }

            await sequelize.query(`
                INSERT INTO gateway_reconciliation (
                    provider,
                    environment,
                    evidence_kind,
                    event_digest,
                    reason_code,
                    created_at,
                    last_seen_at
                )
                VALUES (
                    'payable',
                    :environment,
                    :kind,
                    :digest,
                    :reason,
                    :timestamp,
                    :timestamp
                )
                ON DUPLICATE KEY UPDATE
                    last_seen_at = GREATEST(
                        last_seen_at,
                        :timestamp
                    )
            `, {
                replacements: {
                    environment,
                    kind,
                    digest,
                    reason,
                    timestamp
                },
                transaction,
                logging: false
            });

            return {
                status: 'needs_reconciliation',
                reason
            };
        } catch {
            throw unavailable();
        }
    }

    return Object.freeze({ record });
}

module.exports = {
    createGatewayReconciliation
};
