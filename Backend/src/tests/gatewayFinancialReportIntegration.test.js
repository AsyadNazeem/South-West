'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();
const ExcelJS = require('exceljs');
const { PassThrough } = require('node:stream');

const query = {
    startDate: '2026-12-01',
    endDate: '2026-12-15'
};

function fixture({ unavailable = false, unexpected = false, gross = '1000.00', net = '800.00' } = {}) {
    const calls = [];

    const sequelize = {
        async query(sql) {
            if (sql.includes('GROUP BY p.payment_method')) {
                return [{
                    paymentMethod: 'card',
                    paymentCount: 2,
                    collectedAmount: '1000.00'
                }];
            }

            if (sql.includes('GROUP BY p.payment_status')) {
                return [{
                    paymentStatus: 'partially_refunded',
                    paymentCount: 1,
                    recordedAmount: '500.00'
                }];
            }

            return [{
                paymentCount: 2,
                collectedAmount: '1000.00'
            }];
        }
    };

    const reports = proxyquire(
        '../services/paymentReportService',
        {
            '../models': {
                Payment: { sequelize }
            },
            './gatewayFinancialReportService': {
                async getVerifiedCollections(options) {
                    calls.push(options);

                    if (unexpected) throw Object.assign(new Error('private connection detail'), {
                        original: { code: 'ER_LOCK_WAIT_TIMEOUT' }
                    });
                    if (unavailable) {
                        const error = new Error('Missing table');
                        error.original = {
                            code: 'ER_NO_SUCH_TABLE'
                        };
                        throw error;
                    }

                    return {
                        verifiedPaymentCount: 2,
                        reconciliationCount: 0,
                        grossCollectedAmount: gross,
                        completedRefundAmount: '200.00',
                        reservedRefundAmount: '100.00',
                        netCollectedAmount: net,
                        currency: 'LKR',
                        reportingScope: options.scope,
                        dateBasis: 'original_payment_date',
                        refundBasis: 'current_recorded_balance'
                    };
                }
            }
        }
    );

    const controller = proxyquire(
        '../controllers/paymentReportController',
        {
            '../services/paymentReportService': reports
        }
    );

    return { reports, controller, calls };
}

async function readResponse(handler, requestQuery = query) {
    const response = {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };

    await handler({ query: requestQuery }, response);

    return response;
}

async function readWorkbook(handler) {
    const stream = new PassThrough();
    const chunks = [];
    const headers = {};

    stream.on('data', chunk => chunks.push(chunk));

    stream.setHeader = (name, value) => {
        headers[name] = value;
    };

    stream.status = code => {
        throw new Error('Unexpected export status: ' + code);
    };

    await handler({ query }, stream);

    assert.match(
        headers['Content-Type'],
        /spreadsheetml/
    );

    const workbook = new ExcelJS.Workbook();

    await workbook.xlsx.load(Buffer.concat(chunks));

    return workbook;
}

test('collection API preserves existing totals', async () => {
    const { controller } = fixture();

    const response = await readResponse(
        controller.getCollectionSummary
    );

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.success, true);

    assert.deepEqual(response.body.data.totals, {
        paymentCount: 2,
        collectedAmount: 1000
    });

    const gateway = response.body.data.verifiedGatewayCollections;

    assert.equal(gateway.available, true);
    assert.equal(gateway.grossCollectedAmount, '1000.00');
    assert.equal(gateway.completedRefundAmount, '200.00');
    assert.equal(gateway.reservedRefundAmount, '100.00');
    assert.equal(gateway.netCollectedAmount, '800.00');
});

test('reporting scope cannot be overridden by request', async () => {
    const { controller, calls } = fixture();

    const response = await readResponse(
        controller.getCollectionSummary,
        {
            ...query,
            scope: 'live',
            reportingScope: 'synthetic'
        }
    );

    assert.equal(response.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].scope, 'sandbox');
});

test('missing schema reports unavailable instead of zero', async () => {
    const { controller } = fixture({ unavailable: true });

    const response = await readResponse(
        controller.getCollectionSummary
    );

    assert.equal(response.statusCode, 200);

    const gateway = response.body.data.verifiedGatewayCollections;

    assert.equal(gateway.available, false);
    assert.equal(
        gateway.reason,
        'REPORTING_SCHEMA_UNAVAILABLE'
    );

    assert.equal(gateway.netCollectedAmount, undefined);
    assert.equal(response.body.data.totals.collectedAmount, 1000);
});

test('method and refund APIs include gateway financials', async () => {
    const { controller } = fixture();

    for (const handler of [
        controller.getMethodBreakdown,
        controller.getRefundStatus
    ]) {
        const response = await readResponse(handler);

        assert.equal(response.statusCode, 200);
        assert.equal(response.body.success, true);
        assert.ok(Array.isArray(response.body.data.rows));
        assert.equal(
            response.body.data.verifiedGatewayCollections.available,
            true
        );
    }
});

test('collection Excel export contains original totals', async () => {
    const { controller } = fixture();

    const workbook = await readWorkbook(
        controller.exportCollectionSummary
    );

    const sheet = workbook.getWorksheet('Payment Collection');

    assert.ok(sheet);
    assert.equal(sheet.getCell('A2').value, 2);
    assert.equal(sheet.getCell('B2').value, 1000);
});

test('Excel contains separate gateway financial worksheet', async () => {
    const { controller } = fixture();

    const workbook = await readWorkbook(
        controller.exportCollectionSummary
    );

    const sheet = workbook.getWorksheet('Gateway Financials');

    assert.ok(sheet);

    const values = new Map();

    sheet.eachRow(row => {
        values.set(
            row.getCell(1).value,
            row.getCell(2).value
        );
    });

    assert.equal(values.get('Reporting scope'), 'sandbox');
    assert.equal(values.get('Available'), 'Yes');
    assert.equal(values.get('Gross collections (LKR)'), '1000.00');
    assert.equal(values.get('Completed refunds (LKR)'), '200.00');
    assert.equal(values.get('Reserved refunds (LKR)'), '100.00');
    assert.equal(values.get('Net collections (LKR)'), '800.00');
});

test('Excel explicitly identifies unavailable gateway financials', async () => {
    const { controller } = fixture({ unavailable: true });

    const workbook = await readWorkbook(
        controller.exportCollectionSummary
    );

    const sheet = workbook.getWorksheet('Gateway Financials');
    const values = new Map();

    sheet.eachRow(row => {
        values.set(
            row.getCell(1).value,
            row.getCell(2).value
        );
    });

    assert.equal(values.get('Available'), 'No');

    assert.equal(
        values.get('Unavailable reason'),
        'REPORTING_SCHEMA_UNAVAILABLE'
    );

    assert.equal(
        values.has('Net collections (LKR)'),
        false
    );
});

test('unexpected database errors are reported as 500 without database details', async t => {
    t.mock.method(console, 'error', () => {});
    const { controller } = fixture({ unexpected: true });
    const response = await readResponse(controller.getCollectionSummary);
    assert.equal(response.statusCode, 500);
    assert.equal(response.body.success, false);
    assert.doesNotMatch(JSON.stringify(response.body), /private connection|ER_LOCK_WAIT_TIMEOUT/);
});

test('Excel preserves exact high-precision decimal strings', async () => {
    const gross = '9007199254740993.01';
    const net = '9007199254740793.01';
    const { controller } = fixture({ gross, net });
    const workbook = await readWorkbook(controller.exportCollectionSummary);
    const values = new Map();
    workbook.getWorksheet('Gateway Financials').eachRow(row => values.set(row.getCell(1).value, row.getCell(2).value));
    assert.equal(values.get('Gross collections (LKR)'), gross);
    assert.equal(values.get('Net collections (LKR)'), net);
    assert.equal(values.get('Date basis'), 'original_payment_date');
});

test('transaction API and Excel retain the original report structure without gateway metrics', async () => {
    const { controller, calls } = fixture();
    const response = await readResponse(controller.getTransactionHistory);
    assert.equal(response.statusCode, 200);
    assert.equal(Object.hasOwn(response.body.data, 'verifiedGatewayCollections'), false);
    const workbook = await readWorkbook(controller.exportTransactionHistory);
    assert.equal(workbook.worksheets.length, 1);
    assert.equal(workbook.getWorksheet('Gateway Financials'), undefined);
    assert.equal(calls.length, 0);
});

test('report routes require authentication and reports.view for API and Excel', async t => {
    const express = require('express');
    const { once } = require('node:events');
    const { controller, calls } = fixture();
    const unused = new Proxy({}, { get: () => (_req, res) => res.sendStatus(204) });
    const router = proxyquire('../routes/reportRoutes', {
        '../middleware/authMiddleware': (req, res, next) => {
            const profile = req.get('x-fixture-profile');
            if (!profile) return res.sendStatus(401);
            req.user = { id: 1 };
            req.authorizationPermissionsPromise = Promise.resolve(new Set(profile === 'reader' ? ['reports.view'] : ['payments.view']));
            return next();
        },
        '../controllers/paymentReportController': controller,
        '../controllers/reportController': unused,
        '../controllers/productReportController': unused,
        '../controllers/inventoryReportController': unused
    });
    const app = express();
    app.use('/reports', router);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/reports';
    for (const suffix of ['', '/export']) {
        const url = base + '/payments/collection' + suffix + '?' + new URLSearchParams(query);
        for (const [profile, expected] of [[undefined, 401], ['payment-only', 403], ['reader', 200]]) {
            const response = await fetch(url, { headers: profile ? { 'x-fixture-profile': profile } : {} });
            assert.equal(response.status, expected);
            await response.arrayBuffer();
        }
    }
    assert.equal(calls.length, 2);
});
