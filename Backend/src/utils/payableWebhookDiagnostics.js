'use strict';

const {
    payableStagingSdkEnabled, payableStagingDirectApiEnabled
} = require('../config/payableStagingSdkGate');

const { payableLiveSettlementEnabled } =
    require('../config/payableLiveGate');

const events = new Set([
    'WEBHOOK_RECEIVED',
    'WEBHOOK_RESPONSE',
    'WEBHOOK_CONNECTION_CLOSED',
    'JSON_BODY_CAPTURED',
    'CONTENT_TYPE_REJECTED',
    'JSON_PARSE_FAILED',
    'WEBHOOK_PARSED',
    'REQUIRED_FIELD_INVALID',
    'SIGNATURE_INVALID',
    'MERCHANT_KEY_MISMATCH',
    'CURRENCY_INVALID',
    'AMOUNT_FORMAT_INVALID',
    'STATUS_CODE_INVALID',
    'SIGNED_FIELD_INVALID',
    'CHECK_VALUE_LENGTH_INVALID',
    'CHECK_VALUE_FORMAT_INVALID',
    'SIGNATURE_HASH_MISMATCH',
    'SIGNATURE_VERIFIED',
    'REFERENCE_INVALID',
    'DB_IDENTITY_FAILED',
    'DB_IDENTITY_VERIFIED',
    'EVIDENCE_PERSIST_FAILED',
    'EVIDENCE_STORED',
    'SETTLEMENT_STARTED',
    'SETTLEMENT_COMPLETED',
    'SETTLEMENT_DISABLED',
    'APPLICATION_REJECTED'
]);

function trace(event, env = process.env, status) {
    try {
        const liveDiagnostics =
            env.NODE_ENV === 'production' &&
            env.PAYABLE_LIVE_WEBHOOK_DIAGNOSTICS_ENABLED === 'true' &&
            payableLiveSettlementEnabled(env);

        if (!events.has(event) ||
            !(payableStagingSdkEnabled(env) ||
              payableStagingDirectApiEnabled(env) ||
              liveDiagnostics)) {
            return;
        }

        const entry = {
            timestamp: new Date().toISOString(),
            event
        };

        if (Number.isInteger(status) &&
            status >= 100 && status <= 599) {
            entry.httpStatus = status;
        }

        console.error(
            '[PAYABLE_WEBHOOK_DIAG] ' +
            JSON.stringify(entry)
        );
    } catch {
        // Diagnostics must never interrupt payment processing.
    }
}

module.exports = { trace };
