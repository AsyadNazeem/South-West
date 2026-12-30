'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { Sequelize } = require('sequelize');
const { createHash, randomBytes } = require('node:crypto');

const migration = require(
    '../migrations/20261210190000-create-gateway-payment-evidence'
);

const { createGatewayPaymentEvidence } = require(
    '../services/gatewayPaymentEvidenceService'
);

const { verifyPaymentWebhook } = require(
    '../services/payableSignatureService'
);

const { readPayableConfig } = require(
    '../config/payableConfig'
);

const env = {
    PAYABLE_ENABLED: 'true',
    PAYABLE_ENVIRONMENT: 'sandbox',
    PAYABLE_BASE_URL:
        'https://sandboxipgpayment.payable.lk',
    PAYABLE_CURRENCY: 'LKR',
    PAYABLE_ORIGIN_DOMAIN: 'https://shop.example',
    PAYABLE_RETURN_URL: 'https://shop.example/return',
    PAYABLE_WEBHOOK_URL: 'https://shop.example/payment',
    PAYABLE_REFUND_WEBHOOK_URL:
        'https://shop.example/refund',
    PAYABLE_MERCHANT_KEY: 'test-merchant',
    PAYABLE_MERCHANT_TOKEN: 'test-token',
    PAYABLE_BUSINESS_KEY: 'test-business',
    PAYABLE_BUSINESS_TOKEN: 'test-business-token'
};

const sha512 = value =>
    createHash('sha512')
        .update(value)
        .digest('hex')
        .toUpperCase();

function notification(changes = {}) {
    const data = {
        merchantKey: 'test-merchant',
        payableOrderId: 'order-1',
        payableTransactionId: 'transaction-1',
        payableAmount: '010.0',
        payableCurrency: 'LKR',
        invoiceNo: 'invoice-1',
        statusCode: '02',
        ...changes
    };

    data.checkValue = sha512([
        data.merchantKey,
        data.payableOrderId,
        data.payableTransactionId,
        data.payableAmount,
        data.payableCurrency,
        data.invoiceNo,
        data.statusCode,
        sha512(env.PAYABLE_MERCHANT_TOKEN)
    ].join('|'));

    return data;
}

test('gateway evidence on disposable MySQL', async t => {
    const socketPath = process.env.PG6_TEST_SOCKET;

    assert.match(
        socketPath || '',
        /^\/tmp\/sw-pg6-db\.[a-zA-Z0-9]+\/mysql\.sock$/
    );

    const admin = await mysql.createConnection({
        user: 'root',
        socketPath
    });

    t.after(() => admin.end());

    const [[server]] = await admin.query(
        'SELECT @@datadir AS dir, @@skip_networking AS isolated'
    );

    assert.ok(server.isolated);

    assert.equal(
        server.dir
            .replace(/^\/private/, '')
            .replace(/\/$/, ''),
        socketPath.replace(/mysql\.sock$/, 'data')
    );

    const name =
        'pg6_test_' + randomBytes(10).toString('hex');

    await admin.query('CREATE DATABASE ' + name);

    const db = new Sequelize(name, 'root', '', {
        logging: false,
        dialect: 'mysql',
        dialectOptions: { socketPath }
    });

    t.after(async () => {
        await db.close();

        const cleanup = await mysql.createConnection({
            user: 'root',
            socketPath
        });

        try {
            await cleanup.query('DROP DATABASE ' + name);
        } finally {
            await cleanup.end();
        }
    });

    const q = db.getQueryInterface();

    const service = createGatewayPaymentEvidence({
        sequelize: db,
        env
    });

    async function rows() {
        const [result] = await db.query(
            'SELECT * FROM gateway_payment_evidence ORDER BY id'
        );

        return result;
    }

    await t.test(
        'migration upgrades and resumes safely',
        async () => {
            await migration.up(q);
            await migration.up(q);

            assert.equal((await rows()).length, 0);
        }
    );

    await t.test(
        'valid notification preserves exact signed fields',
        async () => {
            const data = notification();

            await service.ingest(data);

            const records = await rows();

            assert.equal(records.length, 1);
            assert.equal(records[0].signed_amount, '010.0');
            assert.equal(records[0].signed_status_code, '02');
            assert.equal(records[0].signed_check_value,
                data.checkValue);
            assert.equal(records[0].signed_merchant_key,
                data.merchantKey);
            assert.equal(records[0].status,
                'needs_reconciliation');
        }
    );

    await t.test(
        'stored evidence supports signature re-verification',
        async () => {
            const [record] = await rows();

            const restored = {
                merchantKey: record.signed_merchant_key,
                payableOrderId: record.provider_order_id,
                payableTransactionId:
                    record.provider_transaction_id,
                payableAmount: record.signed_amount,
                payableCurrency: record.currency,
                invoiceNo: record.merchant_invoice_ref,
                statusCode: record.signed_status_code,
                checkValue: record.signed_check_value
            };

            assert.equal(
                verifyPaymentWebhook(
                    restored,
                    readPayableConfig(env)
                ),
                true
            );
        }
    );

    await t.test(
        'concurrent duplicate notifications create one record',
        async () => {
            const data = notification({
                invoiceNo: 'concurrent-invoice'
            });

            const results = await Promise.all(
                Array.from({ length: 12 }, () =>
                    service.ingest(data)
                )
            );

            assert.equal(
                new Set(results.map(r => r.digest)).size,
                1
            );

            const records = (await rows()).filter(
                row => row.merchant_invoice_ref ===
                    'concurrent-invoice'
            );

            assert.equal(records.length, 1);
        }
    );

    await t.test(
        'different signed statuses remain separate evidence',
        async () => {
            await service.ingest(notification({
                invoiceNo: 'status-invoice',
                statusCode: '02'
            }));

            await service.ingest(notification({
                invoiceNo: 'status-invoice',
                statusCode: '99'
            }));

            const records = (await rows()).filter(
                row => row.merchant_invoice_ref ===
                    'status-invoice'
            );

            assert.equal(records.length, 2);

            assert.notEqual(
                records[0].event_digest,
                records[1].event_digest
            );
        }
    );

    await t.test(
        'invalid signatures cannot create durable records',
        async () => {
            const before = (await rows()).length;

            await assert.rejects(
                service.ingest({
                    ...notification(),
                    payableAmount: '100.00'
                }),
                /signature/
            );

            assert.equal((await rows()).length, before);
        }
    );

    await t.test(
        'unknown invoice survives service reconstruction',
        async () => {
            const data = notification({
                invoiceNo: 'unknown-invoice'
            });

            const first = await service.ingest(data);

            const restarted =
                createGatewayPaymentEvidence({
                    sequelize: db,
                    env
                });

            const second = await restarted.ingest(data);

            assert.equal(first.digest, second.digest);

            const records = (await rows()).filter(
                row => row.merchant_invoice_ref ===
                    'unknown-invoice'
            );

            assert.equal(records.length, 1);
            assert.equal(records[0].status,
                'needs_reconciliation');
        }
    );

    await t.test(
        'duplicate ingestion preserves existing evidence',
        async () => {
            const data = notification({
                invoiceNo: 'immutable-invoice'
            });

            await service.ingest(data);

            const before = (await rows()).find(
                row => row.merchant_invoice_ref ===
                    'immutable-invoice'
            );

            await service.ingest(data);

            const after = (await rows()).find(
                row => row.merchant_invoice_ref ===
                    'immutable-invoice'
            );

            assert.deepEqual(after, before);
        }
    );

    await t.test(
        'all evidence remains pending reconciliation',
        async () => {
            const records = await rows();

            assert.ok(records.length > 0);

            assert.ok(records.every(
                row => row.status === 'needs_reconciliation'
            ));
        }
    );

    await t.test(
        'migration rollback and re-upgrade work',
        async () => {
            await migration.down(q);

            await assert.rejects(rows());

            await migration.up(q);

            assert.equal((await rows()).length, 0);
        }
    );
});
