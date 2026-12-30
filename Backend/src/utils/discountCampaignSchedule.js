'use strict';

const DAY_MS = 86400000;

function parseCalendarDate(value) {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        throw new Error('Invalid campaign calendar date');
    }

    const date = new Date(value + 'T00:00:00.000Z');

    if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
    ) {
        throw new Error('Invalid campaign calendar date');
    }

    return new Date(value + 'T00:00:00+05:30');
}

function normalizeCampaignDates(startDate, endDate) {
    const start = parseCalendarDate(startDate);
    const lastDay = parseCalendarDate(endDate);

    if (lastDay < start) {
        throw new Error(
            'End date cannot be before start date'
        );
    }

    return {
        start_date: start,
        end_date: new Date(
            lastDay.getTime() + DAY_MS - 1
        )
    };
}

function getCampaignPhase(campaign, now = new Date()) {
    if (!['active', 'scheduled'].includes(campaign.status)) {
        return 'hidden';
    }

    const start = new Date(campaign.start_date).getTime();
    const end = new Date(campaign.end_date).getTime();
    const current = new Date(now).getTime();

    if (
        campaign.start_date == null ||
        campaign.end_date == null ||
        ![start, end, current].every(Number.isFinite) ||
        end < start
    ) {
        return 'hidden';
    }

    if (current < start) return 'upcoming';
    if (current <= end) return 'running';

    return 'ended';
}

function getCountdown(campaign, now = new Date()) {
    const phase = getCampaignPhase(campaign, now);

    if (!['upcoming', 'running'].includes(phase)) {
        return null;
    }

    const target = phase === 'upcoming'
        ? new Date(campaign.start_date).getTime()
        : new Date(campaign.end_date).getTime() + 1;

    const total = Math.max(
        0,
        Math.ceil((target - new Date(now).getTime()) / 1000)
    );

    return {
        phase,
        target_at: new Date(target).toISOString(),
        days: Math.floor(total / 86400),
        hours: Math.floor(total / 3600) % 24,
        minutes: Math.floor(total / 60) % 60,
        seconds: total % 60
    };
}

module.exports = {
    normalizeCampaignDates,
    getCampaignPhase,
    getCountdown
};
