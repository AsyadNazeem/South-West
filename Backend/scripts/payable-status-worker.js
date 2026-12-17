'use strict';

require('dotenv').config();

const { Sequelize, QueryTypes } = require('sequelize');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cursorFile = path.join(
    os.homedir(),
    '.southwest-payable-status-cursor'
);

const cooldownDir = path.join(
    os.homedir(),
    '.southwest-payable-cooldowns'
);

fs.mkdirSync(cooldownDir, {
    recursive: true,
    mode: 0o700
});

function cooldownPath(id) {
    if (!/^[1-9][0-9]{0,19}$/.test(String(id))) {
        throw new Error('INVALID_ATTEMPT_ID');
    }

    return path.join(cooldownDir, String(id));
}

function coolingDown(id) {
    try {
        const until = Number(
            fs.readFileSync(cooldownPath(id), 'utf8')
        );

        return Number.isFinite(until) &&
            until > Date.now();
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
}

function setCooldown(id, milliseconds) {
    fs.writeFileSync(
        cooldownPath(id),
        String(Date.now() + milliseconds),
        { mode: 0o600 }
    );
}

function readCursor() {
    try {
        const value = fs.readFileSync(
            cursorFile, 'utf8'
        ).trim();

        return /^[0-9]{1,20}$/.test(value)
            ? value : '0';
    } catch {
        return '0';
    }
}

function saveCursor(value) {
    const temporary = cursorFile + '.' + process.pid;

    fs.writeFileSync(temporary, String(value), {
        mode: 0o600
    });

    fs.renameSync(temporary, cursorFile);
}

const {
    createPayableStatusService
} = require('../src/services/payableStatusService');

const {
    claimAttempt
} = require('../src/services/gatewayReturnVerification');

const {
    verifyPayableLiveDatabaseIdentity
} = require('../src/config/payableLiveDatabaseIdentity');

const db = new Sequelize(
    process.env.DB_NAME,
    process.env.DB_USER,
    process.env.DB_PASSWORD,
    {
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT),
        dialect: 'mysql',
        logging: false,
        pool: {
            max: 1,
            min: 0,
            idle: 1000,
            acquire: 10000
        }
    }
);

let applicationModels;

async function main() {
    const settlementEnabled =
        process.argv.includes('--settle') &&
        process.env.PAYABLE_STATUS_WORKER_ENABLED === 'true';

    let application;
    await verifyPayableLiveDatabaseIdentity(
        db, process.env
    );

    const service = createPayableStatusService({
        env: process.env
    });

    if (settlementEnabled) {
        applicationModels = require('../src/models');

        await verifyPayableLiveDatabaseIdentity(
            applicationModels.sequelize, process.env
        );

        const {
            createGatewayApplication
        } = require('../src/services/gatewayApplicationService');

        application = createGatewayApplication({
            models: applicationModels,
            env: process.env
        });
    }

    console.log(
        '[PAYABLE_STATUS]',
        settlementEnabled ? 'SETTLEMENT_MODE' : 'READ_ONLY_MODE'
    );

    const attempts = await db.query(`
        SELECT
            a.id,
            a.order_id,
            a.payment_id,
            a.provider,
            a.environment,
            a.provenance,
            a.status,
            a.currency,
            a.expected_amount,
            a.merchant_invoice_ref,
            a.provider_session_uid,
            a.provider_status_indicator,
            a.provider_order_id,
            a.provider_transaction_id
        FROM gateway_payment_attempts a
        INNER JOIN payments p
            ON p.id = a.payment_id
            AND p.order_id = a.order_id
        INNER JOIN orders o
            ON o.id = a.order_id
        WHERE a.provider = 'payable'
          AND a.environment = 'live'
          AND a.provenance = 'live_provider'
          AND a.status IN ('awaiting_payment', 'unknown')
          AND a.provider_session_uid IS NOT NULL
          AND a.provider_status_indicator IS NOT NULL
          AND a.currency = 'LKR'
          AND p.payment_method = 'card'
          AND p.payment_status = 'pending'
          AND o.order_type = 'online'
          AND o.status = 'pending'
          AND o.payment_status = 'unpaid'
        ORDER BY
            CASE WHEN a.id > :cursor THEN 0 ELSE 1 END,
            a.id ASC
        LIMIT 5
    `, {
        type: QueryTypes.SELECT,
        replacements: { cursor: readCursor() }
    });

    console.log(
        '[PAYABLE_STATUS] Eligible attempts:',
        attempts.length
    );

    let verified = 0;
    let settled = 0;
    let unconfirmed = 0;
    let errors = 0;

    let skipped = 0;

    for (const attempt of attempts) {
        if (coolingDown(attempt.id)) {
            skipped++;
            saveCursor(attempt.id);
            continue;
        }

        try {
            if (!claimAttempt(attempt.id)) {
                skipped++;
                saveCursor(attempt.id);
                continue;
            }

            setCooldown(attempt.id, 120000);

            const result = await service.check(attempt);

            if (result.status === 'session_expired') {
                setCooldown(attempt.id, 3600000);
            }

            console.log(JSON.stringify({
                event: 'PAYABLE_STATUS_RESULT',
                orderId: attempt.order_id,
                attemptId: attempt.id,
                result: result.status
            }));

            if (result.status === 'verified_success') {
                verified++;

                if (settlementEnabled) {
                    const outcome = await application.ingestWebhook(
                        result.evidence
                    );

                    if (outcome.settled === true) {
                        settled++;
                    }

                    console.log(JSON.stringify({
                        event: 'PAYABLE_STATUS_SETTLEMENT',
                        orderId: attempt.order_id,
                        settled: outcome.settled === true
                    }));
                }
            } else {
                unconfirmed++;
            }

        } catch (error) {
            errors++;

            console.log(JSON.stringify({
                event: 'PAYABLE_STATUS_ERROR',
                orderId: attempt.order_id,
                attemptId: attempt.id,
                reason: /^[A-Z_]+$/.test(error.message)
                    ? error.message
                    : 'REQUEST_FAILED'
            }));
        }

        saveCursor(attempt.id);

        await new Promise(resolve =>
            setTimeout(resolve, 1000)
        );
    }

    console.table({
        checked: attempts.length - skipped,
        skipped,
        verified,
        unconfirmed,
        errors,
        settled,
        databaseWritesEnabled: settlementEnabled
    });
}

main()
    .catch(error => {
        const safe = value =>
            typeof value === 'string' &&
            /^[A-Za-z0-9_]{1,100}$/.test(value)
                ? value : 'REDACTED';

        console.error(JSON.stringify({
            event: 'PAYABLE_STATUS_WORKER_FAILED',
            name: safe(error.name),
            code: safe(error.code),
            reason: safe(error.message),
            databaseCode: safe(error.original?.code)
        }));

        process.exitCode = 1;
    })
    .finally(async () => {
        try {
            if (applicationModels) {
                await applicationModels.sequelize.close();
            }
        } finally {
            await db.close();
        }
    });
