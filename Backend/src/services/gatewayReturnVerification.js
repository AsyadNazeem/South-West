'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WINDOW_MS = 30000;

function claimAttempt(id, {
    directory = path.join(
        os.homedir(),
        '.southwest-payable-verification'
    ),
    now = Date.now()
} = {}) {
    const attemptId = String(id);

    if (!/^[1-9][0-9]{0,19}$/.test(attemptId)) {
        throw new Error('INVALID_ATTEMPT_ID');
    }

    const attemptDirectory = path.join(
        directory,
        attemptId
    );

    fs.mkdirSync(attemptDirectory, {
        recursive: true,
        mode: 0o700
    });

    const window = Math.floor(now / WINDOW_MS);

    const filename = path.join(
        attemptDirectory,
        String(window)
    );

    try {
        const fd = fs.openSync(
            filename, 'wx', 0o600
        );

        fs.closeSync(fd);
    } catch (error) {
        if (error.code === 'EEXIST') return false;
        throw error;
    }

    // Remove old polling markers.
    for (const entry of fs.readdirSync(attemptDirectory)) {
        if (/^[0-9]+$/.test(entry) &&
            Number(entry) < window - 2) {
            try {
                fs.unlinkSync(
                    path.join(attemptDirectory, entry)
                );
            } catch {
                // Cleanup must not affect verification.
            }
        }
    }

    return true;
}

function selectEligibleAttempt(order, payment, attempts) {
    if (
        !order ||
        !payment ||
        order.order_type !== 'online' ||
        order.status !== 'pending' ||
        order.payment_status !== 'unpaid' ||
        payment.payment_method !== 'card' ||
        payment.payment_status !== 'pending' ||
        String(payment.order_id) !== String(order.id) ||
        !Array.isArray(attempts) ||
        attempts.length !== 1
    ) {
        return null;
    }

    const attempt = attempts[0];

    if (
        String(attempt.order_id) !== String(order.id) ||
        String(attempt.payment_id) !== String(payment.id) ||
        attempt.provider !== 'payable' ||
        attempt.environment !== 'live' ||
        attempt.provenance !== 'live_provider' ||
        attempt.currency !== 'LKR' ||
        !['awaiting_payment', 'unknown'].includes(
            attempt.status
        ) ||
        !attempt.provider_session_uid ||
        !attempt.provider_status_indicator
    ) {
        return null;
    }

    return attempt;
}

async function verifyReturnAttempt({
    attempt,
    check,
    settle,
    claim = claimAttempt
}) {
    if (!attempt || !claim(attempt.id)) {
        return {
            checked: false,
            settled: false
        };
    }

    const result = await check(attempt);

    if (result.status !== 'verified_success') {
        return {
            checked: true,
            settled: false
        };
    }

    const outcome = await settle(result.evidence);

    return {
        checked: true,
        settled: outcome.settled === true
    };
}

module.exports = {
    claimAttempt,
    selectEligibleAttempt,
    verifyReturnAttempt
};
