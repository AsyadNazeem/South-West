'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    normalizeCampaignDates,
    getCampaignPhase,
    getCountdown
} = require('../utils/discountCampaignSchedule');

const dates = normalizeCampaignDates(
    '2026-12-20',
    '2026-12-25'
);

const campaign = {
    ...dates,
    status: 'scheduled'
};

test('Campaign starts at Sri Lanka midnight', () => {
    assert.equal(
        dates.start_date.toISOString(),
        '2026-12-19T18:30:00.000Z'
    );
});

test('End date includes the entire selected day', () => {
    assert.equal(
        dates.end_date.toISOString(),
        '2026-12-25T18:29:59.999Z'
    );
});

test('Single-day campaigns are supported', () => {
    const result = normalizeCampaignDates(
        '2026-12-25',
        '2026-12-25'
    );

    assert.equal(
        result.end_date - result.start_date,
        86399999
    );
});

test('Invalid dates are rejected', () => {
    assert.throws(() =>
        normalizeCampaignDates(
            '2026-02-30',
            '2026-03-01'
        )
    );
});

test('Reversed dates are rejected', () => {
    assert.throws(() =>
        normalizeCampaignDates(
            '2026-12-25',
            '2026-12-20'
        )
    );
});

test('Upcoming campaign shows start countdown', () => {
    assert.equal(
        getCampaignPhase(
            campaign,
            new Date(dates.start_date - 1000)
        ),
        'upcoming'
    );
});

test('Campaign starts at exact midnight', () => {
    assert.equal(
        getCampaignPhase(campaign, dates.start_date),
        'running'
    );
});

test('Campaign remains running on its last day', () => {
    assert.equal(
        getCampaignPhase(campaign, dates.end_date),
        'running'
    );
});

test('Expired countdown is hidden', () => {
    assert.equal(
        getCountdown(
            campaign,
            new Date(dates.end_date.getTime() + 1)
        ),
        null
    );
});

for (const status of [
    'draft', 'paused', 'cancelled', 'expired'
]) {
    test(`${status} campaigns remain hidden`, () => {
        assert.equal(
            getCountdown(
                { ...campaign, status },
                dates.start_date
            ),
            null
        );
    });
}

test('Countdown calculates all four time units', () => {
    const remaining =
        (2 * 86400 + 3 * 3600 + 4 * 60 + 5) * 1000;

    const result = getCountdown(
        campaign,
        new Date(dates.start_date - remaining)
    );

    assert.equal(result.days, 2);
    assert.equal(result.hours, 3);
    assert.equal(result.minutes, 4);
    assert.equal(result.seconds, 5);
});

test('Countdown switches from start to end', () => {
    const before = getCountdown(
        campaign,
        new Date(dates.start_date - 1000)
    );

    const after = getCountdown(
        campaign,
        dates.start_date
    );

    assert.equal(before.phase, 'upcoming');
    assert.equal(before.seconds, 1);
    assert.equal(after.phase, 'running');
    assert.equal(after.days, 6);
});

test('Invalid campaign dates remain hidden', () => {
    assert.equal(
        getCountdown({
            ...campaign,
            start_date: 'invalid'
        }),
        null
    );
});
