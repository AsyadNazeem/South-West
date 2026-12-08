'use strict';

const { randomUUID } = require('node:crypto');
const { Op } = require('sequelize');

const {
    sequelize,
    Order,
    ReviewInvitation
} = require('../models');

const {
    prepareReviewEmail,
    attachReviewEmailImages
} = require('./reviewEmailPreparationService');

const {
    isReviewEmailOptedOut
} = require('./reviewEmailOptOutService');

const {
    sendProductReviewInvitation
} = require('./emailService');

let running = false;
let stopping = false;

function resumeReviewEmailWorker() {
    stopping = false;
}

async function drainReviewEmailWorker() {
    stopping = true;

    while (running) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

function enabled() {
    return (
        process.env.REVIEW_EMAIL_ENABLED === 'true' &&
        process.env.REVIEW_EMAIL_WORKER_ENABLED === 'true'
    );
}

function getConfig() {
    const reminderDays = Number(
        process.env.REVIEW_EMAIL_REMINDER_DAYS || 7
    );

    const maxAttempts = Number(
        process.env.REVIEW_EMAIL_MAX_ATTEMPTS || 3
    );

    if (
        !Number.isInteger(reminderDays) ||
        reminderDays < 1 ||
        reminderDays > 90
    ) {
        throw new Error('Invalid review reminder configuration');
    }

    if (
        !Number.isInteger(maxAttempts) ||
        maxAttempts < 1 ||
        maxAttempts > 10
    ) {
        throw new Error('Invalid review retry configuration');
    }

    return { reminderDays, maxAttempts };
}

async function claimNextInvitation(config) {
    const now = new Date();

    return sequelize.transaction(async transaction => {
        const invitation = await ReviewInvitation.findOne({
            where: {
                [Op.and]: [
                    {
                        [Op.or]: [
                            {
                                status: 'pending',
                                scheduled_at: {
                                    [Op.lte]: now
                                }
                            },
                            {
                                status: 'reminder_pending',
                                reminder_at: {
                                    [Op.lte]: now
                                }
                            }
                        ]
                    },
                    {
                        [Op.or]: [
                            { next_attempt_at: null },
                            {
                                next_attempt_at: {
                                    [Op.lte]: now
                                }
                            }
                        ]
                    }
                ]
            },
            order: [['id', 'ASC']],
            transaction,
            lock: transaction.LOCK.UPDATE,
            logging: false
        });

        if (!invitation) return null;

        const isReminder =
            invitation.status === 'reminder_pending';

        const processingToken = randomUUID();

        await invitation.update({
            status: 'processing',
            processing_token: processingToken,
            processing_started_at: now,
            attempt_count: invitation.attempt_count + 1
        }, {
            transaction,
            logging: false
        });

        return {
            id: invitation.id,
            orderId: invitation.order_id,
            processingToken,
            isReminder,
            attemptCount: invitation.attempt_count
        };
    });
}

async function updateClaim(job, values) {
    const [affected] = await ReviewInvitation.update({
        ...values,
        processing_token: null,
        processing_started_at: null
    }, {
        where: {
            id: job.id,
            status: 'processing',
            processing_token: job.processingToken
        },
        logging: false
    });

    if (affected !== 1) {
        throw new Error('Review invitation claim lost');
    }
}

async function prepareClaim(job) {
    return sequelize.transaction(async transaction => {
        // Maintain order -> invitation -> item lock order.
        await Order.findByPk(job.orderId, {
            transaction,
            lock: transaction.LOCK.UPDATE,
            logging: false
        });

        const invitation = await ReviewInvitation.findOne({
            where: {
                id: job.id,
                status: 'processing',
                processing_token: job.processingToken
            },
            transaction,
            lock: transaction.LOCK.UPDATE,
            logging: false
        });

        if (!invitation) {
            throw new Error('Review invitation claim lost');
        }

        return prepareReviewEmail(
            invitation,
            transaction
        );
    });
}

async function processInvitation(job, config) {
    let deliveryStarted = false;

    try {
        let details = await prepareClaim(job);

        if (details.skip) {
            await updateClaim(job, {
                status: job.isReminder
                    ? 'completed'
                    : 'skipped',
                last_error: details.reason,
                next_attempt_at: null
            });

            return 'skipped';
        }

        details = await attachReviewEmailImages(details);

        // Recheck eligibility after preparing images.
        const current = await prepareClaim(job);

        if (
            current.skip ||
            await isReviewEmailOptedOut(current.to)
        ) {
            await updateClaim(job, {
                status: job.isReminder
                    ? 'completed'
                    : 'skipped',
                next_attempt_at: null,
                last_error: current.reason ||
                    'recipient_opted_out'
            });

            return 'skipped';
        }

        const images = new Map(
            details.products.map(product => [
                product.itemId,
                product.imageUrl
            ])
        );

        details = {
            ...current,
            products: current.products.map(product => ({
                ...product,
                imageUrl: images.get(product.itemId) || null
            }))
        };

        if (!enabled()) {
            await updateClaim(job, {
                status: job.isReminder
                    ? 'reminder_pending'
                    : 'pending',
                attempt_count: Math.max(
                    0,
                    job.attemptCount - 1
                ),
                next_attempt_at: null
            });

            return 'paused';
        }

        deliveryStarted = true;

        const result = await sendProductReviewInvitation({
            ...details,
            isReminder: job.isReminder
        });

        const expectedRecipient = String(details.to)
            .trim()
            .toLowerCase();

        const accepted = Array.isArray(result?.accepted)
            ? result.accepted.map(address =>
                String(address).trim().toLowerCase()
            )
            : [];

        const rejected = Array.isArray(result?.rejected)
            ? result.rejected.map(address =>
                String(address).trim().toLowerCase()
            )
            : [];

        if (
            !accepted.includes(expectedRecipient) ||
            rejected.includes(expectedRecipient)
        ) {
            throw new Error(
                'Review email recipient acceptance not confirmed'
            );
        }

        const now = new Date();

        if (job.isReminder) {
            await updateClaim(job, {
                status: 'completed',
                reminder_sent_at: now,
                attempt_count: 0,
                next_attempt_at: null,
                last_error: null
            });
        } else {
            await updateClaim(job, {
                status: 'reminder_pending',
                sent_at: now,
                reminder_at: new Date(
                    now.getTime() +
                    config.reminderDays * 86400000
                ),
                attempt_count: 0,
                next_attempt_at: null,
                last_error: null
            });
        }

        console.log(
            '[REVIEW EMAIL] Sent invitation:',
            job.id,
            job.isReminder ? 'reminder' : 'initial'
        );

        return 'sent';

    } catch (error) {
        // Do not log email addresses, tokens or SMTP payloads.
        const exhausted =
            job.attemptCount >= config.maxAttempts;

        // A transport error can occur after SMTP acceptance.
        // Do not automatically retry ambiguous delivery.
        const uncertain = deliveryStarted;

        await updateClaim(job, {
            status: exhausted || uncertain
                ? 'failed'
                : job.isReminder
                    ? 'reminder_pending'
                    : 'pending',

            next_attempt_at: exhausted || uncertain
                ? null
                : new Date(
                    Date.now() +
                    job.attemptCount * 15 * 60000
                ),

            last_error: uncertain
                ? 'delivery_outcome_uncertain'
                : 'review_email_preparation_failed'
        });

        console.error(
            '[REVIEW EMAIL] Processing failed:',
            job.id
        );

        return 'failed';
    }
}

async function recoverInterruptedInvitations() {
    const cutoff = new Date(
        Date.now() - 30 * 60 * 1000
    );

    const [affected] = await ReviewInvitation.update({
        status: 'failed',
        processing_token: null,
        processing_started_at: null,
        next_attempt_at: null,
        last_error: 'interrupted_delivery_outcome_unknown'
    }, {
        where: {
            status: 'processing',
            processing_started_at: {
                [Op.lt]: cutoff
            }
        },
        logging: false
    });

    if (affected > 0) {
        console.warn(
            '[REVIEW EMAIL] Interrupted jobs marked failed:',
            affected
        );
    }

    return affected;
}

async function runReviewEmailWorker() {
    if (stopping || !enabled()) {
        return {
            enabled: false,
            processed: 0
        };
    }

    if (running) {
        return {
            enabled: true,
            busy: true,
            processed: 0
        };
    }

    running = true;

    let processed = 0;

    try {
        const config = getConfig();

        await recoverInterruptedInvitations();

        // Limit work per cycle.
        for (let i = 0; i < 20; i++) {
            if (stopping || !enabled()) break;

            const job = await claimNextInvitation(config);

            if (!job) break;

            await processInvitation(job, config);

            processed++;
        }

        return {
            enabled: true,
            processed
        };
    } finally {
        running = false;
    }
}

module.exports = {
    runReviewEmailWorker,
    resumeReviewEmailWorker,
    drainReviewEmailWorker
};
