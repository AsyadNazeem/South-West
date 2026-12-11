'use strict';

const {
    requiresStagingProtection
} = require('../src/config/stagingEnvironment');

if (requiresStagingProtection()) {
    throw new Error('STAGING_STANDALONE_WORKER_BLOCKED');
}
require('dotenv').config({ quiet: true });
if (requiresStagingProtection()) {
    throw new Error('STAGING_STANDALONE_WORKER_BLOCKED');
}

const {
    runReviewEmailWorker,
    resumeReviewEmailWorker,
    drainReviewEmailWorker
} = require('../src/services/reviewEmailWorkerService');

let timer = null;

function startWorker() {
    if (
        process.env.REVIEW_EMAIL_ENABLED !== 'true' ||
        process.env.REVIEW_EMAIL_WORKER_ENABLED !== 'true'
    ) {
        console.log('[REVIEW EMAIL] Worker disabled');
        return false;
    }

    if (timer) return true;

    const interval = Number(
        process.env.REVIEW_EMAIL_WORKER_INTERVAL_MS || 300000
    );

    if (
        !Number.isInteger(interval) ||
        interval < 10000 ||
        interval > 3600000
    ) {
        console.error('[REVIEW EMAIL] Invalid worker interval');
        return false;
    }

    resumeReviewEmailWorker();

    async function tick() {
        try {
            await runReviewEmailWorker();
        } catch {
            console.error('[REVIEW EMAIL] Worker cycle failed');
        }
    }

    timer = setInterval(tick, interval);
    timer.unref();

    console.log('[REVIEW EMAIL] Worker started. Interval:', interval, 'ms');

    void tick();
    return true;
}

async function stopWorker() {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }

    await drainReviewEmailWorker();

    console.log('[REVIEW EMAIL] Worker stopped');
}

module.exports = { startWorker, stopWorker };
