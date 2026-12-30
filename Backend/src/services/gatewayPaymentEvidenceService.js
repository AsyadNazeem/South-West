'use strict';

const { verifyPayableLiveDatabaseIdentity } =
    require('../config/payableLiveDatabaseIdentity');

const { payableLiveSettlementEnabled } = require('../config/payableLiveGate');


const { createHash } = require('node:crypto');
const { trace: webhookTrace } =
    require('../utils/payableWebhookDiagnostics');
const { readGatewayPaymentConfig } =
    require('../config/payableConfig');
const { inspectPaymentWebhook } =
    require('./payableSignatureService');

const fields = Object.freeze([
    'merchantKey',
    'payableOrderId',
    'payableTransactionId',
    'payableAmount',
    'payableCurrency',
    'invoiceNo',
    'statusCode',
    'checkValue'
]);

function createGatewayPaymentEvidence({
    sequelize,
    env = {}
}) {
    const config = readGatewayPaymentConfig(env);

    if (!config.enabled) {
        throw new Error('Gateway disabled');
    }

    if (config.environment !== 'sandbox' &&
        !payableLiveSettlementEnabled(env)) {
        throw new Error('Only sandbox ingestion is supported');
    }

    async function ingest(data) {
        if (!data || typeof data !== 'object' ||
            Array.isArray(data)) {
            webhookTrace('REQUIRED_FIELD_INVALID', env);
            throw new Error('Invalid webhook');
        }

        const snapshot = {};

        for (const field of fields) {
            if (!Object.hasOwn(data, field) ||
                typeof data[field] !== 'string' ||
                data[field].length > 512) {
                webhookTrace('REQUIRED_FIELD_INVALID', env);
                throw new Error('Invalid webhook field');
            }

            snapshot[field] = data[field];
        }

        const signatureResult =
            inspectPaymentWebhook(snapshot, config);

        if (signatureResult !== 'SIGNATURE_VERIFIED') {
            webhookTrace(signatureResult, env);
            webhookTrace('SIGNATURE_INVALID', env);
            throw new Error('Invalid webhook signature');
        }

        webhookTrace('SIGNATURE_VERIFIED', env);

        const reference = (value, max) =>
            value.length <= max &&
            /^[A-Za-z0-9_.:-]+$/.test(value);

        if (
            !reference(snapshot.invoiceNo, 100) ||
            !reference(snapshot.payableOrderId, 150) ||
            !reference(snapshot.payableTransactionId, 150) ||
            snapshot.payableAmount.length > 64 ||
            snapshot.statusCode.length > 32
        ) {
            webhookTrace('REFERENCE_INVALID', env);
            throw new Error('Unsupported webhook representation');
        }

        const digest = createHash('sha256')
            .update(JSON.stringify(
                fields.slice(0, -1).map(
                    field => snapshot[field]
                )
            ))
            .digest('hex');

        const persist = transaction => sequelize.query(`
            INSERT INTO gateway_payment_evidence (
                provider,
                environment,
                event_digest,
                merchant_invoice_ref,
                provider_order_id,
                provider_transaction_id,
                signed_amount,
                currency,
                signed_status_code,
                signed_merchant_key,
                signed_check_value
            ) VALUES (
                :provider,
                :environment,
                :digest,
                :invoice,
                :orderId,
                :transactionId,
                :amount,
                :currency,
                :statusCode,
                :merchantKey,
                :checkValue
            )
            ON DUPLICATE KEY UPDATE id = id
        `, {
            replacements: {
                provider: 'payable',
                environment: config.environment,
                digest,
                invoice: snapshot.invoiceNo,
                orderId: snapshot.payableOrderId,
                transactionId: snapshot.payableTransactionId,
                amount: snapshot.payableAmount,
                currency: snapshot.payableCurrency,
                statusCode: snapshot.statusCode,
                merchantKey: snapshot.merchantKey,
                checkValue: snapshot.checkValue
            },
            transaction,
            logging: false
        });

        if (config.environment === 'live') {
            await sequelize.transaction(async transaction => {
                try {
                    await verifyPayableLiveDatabaseIdentity(
                        sequelize, env, transaction
                    );
                } catch (error) {
                    webhookTrace('DB_IDENTITY_FAILED', env);
                    throw error;
                }

                webhookTrace('DB_IDENTITY_VERIFIED', env);

                try {
                    await persist(transaction);
                } catch (error) {
                    webhookTrace('EVIDENCE_PERSIST_FAILED', env);
                    throw error;
                }
            });
        } else if (require('../config/stagingEnvironment').requiresStagingProtection(env)) {
            await sequelize.transaction(async transaction => {
                try {
                    await require('../config/stagingDatabaseIdentity').verifyStagingDatabaseIdentity(sequelize, env, transaction);
                } catch (error) {
                    webhookTrace('DB_IDENTITY_FAILED', env);
                    throw error;
                }

                webhookTrace('DB_IDENTITY_VERIFIED', env);

                try {
                    await persist(transaction);
                } catch (error) {
                    webhookTrace('EVIDENCE_PERSIST_FAILED', env);
                    throw error;
                }
            });
        } else {
            await persist();
        }
        webhookTrace('EVIDENCE_STORED', env);

        // No provider status is interpreted here.
        // No payment or order is marked paid.
        return {
            accepted: true,
            digest
        };
    }

    return Object.freeze({ ingest });
}

module.exports = { createGatewayPaymentEvidence };
