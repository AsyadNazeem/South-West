'use strict';

const {
    readGatewayPaymentConfig
} = require('../config/payableConfig');

const {
    payableLiveSettlementEnabled
} = require('../config/payableLiveGate');

const {
    decryptIndicator
} = require('./gatewaySessionCrypto');

const {
    inspectPaymentWebhook
} = require('./payableSignatureService');

const {
    amountMinorUnits
} = require('../utils/paymentAmount');

const REQUIRED_FIELDS = [
    'merchantKey',
    'payableOrderId',
    'payableTransactionId',
    'payableAmount',
    'payableCurrency',
    'invoiceNo',
    'statusCode',
    'checkValue'
];

function createPayableStatusService({
    env = process.env,
    fetchImpl = globalThis.fetch
} = {}) {
    const config = readGatewayPaymentConfig(env);

    if (
        !config.enabled ||
        config.environment !== 'live' ||
        config.origin !== 'https://ipgpayment.payable.lk' ||
        config.stage !== 'pro' ||
        !payableLiveSettlementEnabled(env) ||
        typeof fetchImpl !== 'function'
    ) {
        throw new Error('STATUS_SERVICE_UNAVAILABLE');
    }

    async function check(attempt) {
        if (
            !attempt ||
            attempt.provider !== 'payable' ||
            attempt.environment !== 'live' ||
            attempt.provenance !== 'live_provider' ||
            attempt.currency !== 'LKR' ||
            !/^[1-9][0-9]{0,19}$/.test(String(attempt.id)) ||
            !['awaiting_payment', 'unknown', 'confirmed']
                .includes(attempt.status)
        ) {
            throw new Error('STATUS_ATTEMPT_INVALID');
        }

        const uid = attempt.provider_session_uid;

        if (
            typeof uid !== 'string' ||
            !/^[A-Za-z0-9_.:-]{1,150}$/.test(uid) ||
            !attempt.provider_status_indicator
        ) {
            throw new Error('STATUS_SESSION_UNAVAILABLE');
        }

        const indicator = decryptIndicator(
            attempt.provider_status_indicator,
            `payable:live:${attempt.id}:${uid}`,
            env
        );

        const response = await fetchImpl(
            'https://ipgpayment.payable.lk/ipg/pro/check-status',
            {
                method: 'POST',
                redirect: 'error',
                signal: AbortSignal.timeout(10000),
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                },
                body: JSON.stringify({
                    uid,
                    statusIndicator: indicator
                })
            }
        );

        if (
            !response.ok ||
            !/^application\/json(?:\s*;|$)/i.test(
                response.headers.get('content-type') || ''
            )
        ) {
            await response.body?.cancel();
            throw new Error('STATUS_HTTP_REJECTED');
        }

        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;

        try {
            while (true) {
                const { done, value } = await reader.read();

                if (done) break;

                size += value.byteLength;

                if (size > 65536) {
                    throw new Error('STATUS_RESPONSE_TOO_LARGE');
                }

                chunks.push(Buffer.from(value));
            }
        } catch (error) {
            reader.cancel().catch(() => {});
            throw error;
        } finally {
            reader.releaseLock();
        }

        const result = JSON.parse(
            new TextDecoder('utf-8', {
                fatal: true
            }).decode(Buffer.concat(chunks)),
            (key, value, context) => {
                if (
                    key === 'statusCode' &&
                    typeof value === 'number'
                ) {
                    if (
                        !context ||
                        !/^-?[0-9]+$/.test(context.source)
                    ) {
                        throw new Error('STATUS_FIELD_INVALID');
                    }

                    return context.source;
                }

                return value;
            }
        );

        if (result?.status !== 200) {
            return { status: 'unverified' };
        }

        const data = result.data;

        if (
            !data ||
            typeof data !== 'object' ||
            Array.isArray(data)
        ) {
            return { status: 'unverified' };
        }

        const missingFields = REQUIRED_FIELDS.filter(
            field => !Object.hasOwn(data, field)
        );

        if (missingFields.length) {
            const knownStatuses = [
                'SUCCESS', 'PENDING', 'FAILED',
                'FAILURE', 'CANCELLED', 'EXPIRED'
            ];

            console.log(JSON.stringify({
                event: 'PAYABLE_STATUS_INCOMPLETE',
                orderId: attempt.order_id,
                providerStatus: knownStatuses.includes(
                    data.statusMessage
                ) ? data.statusMessage : 'UNKNOWN',
                missingFields
            }));
        }

        if (
            missingFields.length &&
            data.statusMessage === 'EXPIRED'
        ) {
            return { status: 'session_expired' };
        }

        if (
            missingFields.length &&
            data.statusMessage === 'PENDING'
        ) {
            return { status: 'not_confirmed' };
        }

        const evidence = Object.create(null);

        for (const field of REQUIRED_FIELDS) {
            if (!Object.hasOwn(data, field)) {
                throw new Error('STATUS_FIELD_MISSING');
            }

            if (typeof data[field] === 'string') {
                evidence[field] = data[field];
            } else if (
                field === 'statusCode' &&
                Number.isSafeInteger(data[field])
            ) {
                evidence[field] = String(data[field]);
            } else {
                throw new Error('STATUS_FIELD_INVALID');
            }
        }

        if (
            inspectPaymentWebhook(evidence, config) !==
            'SIGNATURE_VERIFIED'
        ) {
            throw new Error('STATUS_SIGNATURE_INVALID');
        }

        if (
            evidence.invoiceNo !== attempt.merchant_invoice_ref ||
            evidence.payableCurrency !== attempt.currency ||
            amountMinorUnits(evidence.payableAmount) !==
                amountMinorUnits(String(attempt.expected_amount))
        ) {
            throw new Error('STATUS_PAYMENT_MISMATCH');
        }

        if (
            attempt.provider_order_id &&
            evidence.payableOrderId !== attempt.provider_order_id
        ) {
            throw new Error('STATUS_ORDER_MISMATCH');
        }

        if (
            attempt.provider_transaction_id &&
            evidence.payableTransactionId !==
                attempt.provider_transaction_id
        ) {
            throw new Error('STATUS_TRANSACTION_MISMATCH');
        }

        if (evidence.statusCode !== '1') {
            return { status: 'not_confirmed' };
        }

        return {
            status: 'verified_success',
            evidence
        };
    }

    return Object.freeze({ check });
}

module.exports = { createPayableStatusService };
