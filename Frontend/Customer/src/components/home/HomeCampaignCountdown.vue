<script setup>
import {
    computed,
    onMounted,
    onBeforeUnmount,
    ref
} from 'vue'

import api from '@/services/api'

const props = defineProps({
    docked: {
        type: Boolean,
        default: false
    }
})

const inlineTarget = ref(null)
let targetObserver = null

function resolveInlineTarget() {
    const target = document.getElementById(
        'campaign-countdown-inline'
    )

    if (inlineTarget.value !== target) {
        inlineTarget.value = target
    }
}

const campaign = ref(null)
const now = ref(Date.now())

let clockOffset = 0
let clockTimer = null
let refreshTimer = null
let request = null
let disposed = false
let lastRefresh = 0

const REFRESH_INTERVAL_MS = 5 * 60 * 1000

function updateClock() {
    now.value = Date.now() + clockOffset
}

async function loadCountdown() {
    if (disposed || request) return

    const controller = new AbortController()
    request = controller

    const startedAt = Date.now()
    lastRefresh = startedAt

    try {
        const response = await api.get(
            '/store/campaign-countdown',
            {
                signal: controller.signal,
                timeout: 10000
            }
        )

        if (disposed) return

        const body = response.data
        const serverTime = Date.parse(body.server_time)

        if (!Number.isFinite(serverTime)) {
            campaign.value = null
            return
        }

        const midpoint =
            (startedAt + Date.now()) / 2

        clockOffset = serverTime - midpoint

        updateClock()

        const data = body.data

        if (!data) {
            campaign.value = null
            return
        }

        const start = Date.parse(data.start_date)
        const end = Date.parse(data.end_date) + 1

        if (
            !Number.isFinite(start) ||
            !Number.isFinite(end) ||
            end <= start
        ) {
            campaign.value = null
            return
        }

        campaign.value = {
            ...data,
            start,
            end
        }
    } catch {
        if (!disposed) {
            campaign.value = null
        }
    } finally {
        request = null
    }
}

const countdown = computed(() => {
    const selected = campaign.value

    if (!selected || now.value >= selected.end) {
        return null
    }

    const upcoming = now.value < selected.start

    const target = upcoming
        ? selected.start
        : selected.end

    const seconds = Math.max(
        0,
        Math.ceil((target - now.value) / 1000)
    )

    return {
        title: upcoming
            ? 'Sale Starts In'
            : 'Sale Ends In',

        units: [
            {
                label: 'Days',
                value: Math.floor(seconds / 86400)
            },
            {
                label: 'Hours',
                value: Math.floor(seconds / 3600) % 24
            },
            {
                label: 'Minutes',
                value: Math.floor(seconds / 60) % 60
            },
            {
                label: 'Seconds',
                value: seconds % 60
            }
        ]
    }
})

const overlayOpacity = computed(() => {
    const value = Number(
        campaign.value?.overlay_opacity ?? 45
    )

    return Number.isFinite(value)
        ? Math.min(80, Math.max(30, value)) / 100
        : 0.45
})

function tick() {
    const previous = now.value

    updateClock()

    const selected = campaign.value

    if (!selected) return

    const crossedStart =
        previous < selected.start &&
        now.value >= selected.start

    const crossedEnd =
        previous < selected.end &&
        now.value >= selected.end

    if (
        (crossedStart || crossedEnd) &&
        document.visibilityState === 'visible'
    ) {
        loadCountdown()
    }
}

function handleVisibility() {
    if (document.visibilityState === 'visible') {
        tick()

        if (Date.now() - lastRefresh >= REFRESH_INTERVAL_MS) {
            loadCountdown()
        }
    }
}

onMounted(() => {
    resolveInlineTarget()

    targetObserver = new MutationObserver(
        resolveInlineTarget
    )

    targetObserver.observe(
        document.getElementById('app') || document.body,
        {
            childList: true,
            subtree: true
        }
    )

    loadCountdown()

    clockTimer = setInterval(tick, 1000)

    refreshTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') {
            return
        }

        if (Date.now() - lastRefresh >= REFRESH_INTERVAL_MS) {
            loadCountdown()
        }
    }, 15000)

    document.addEventListener(
        'visibilitychange',
        handleVisibility
    )
})

onBeforeUnmount(() => {
    targetObserver?.disconnect()
    disposed = true

    clearInterval(clockTimer)
    clearInterval(refreshTimer)

    request?.abort()

    document.removeEventListener(
        'visibilitychange',
        handleVisibility
    )
})
</script>

<template>
    <Teleport v-if="inlineTarget" :to="inlineTarget">
        <section
        v-if="campaign && countdown"
        class="campaign-countdown countdown-inline"
        :class="{ 'has-background': campaign.background_url }"
        aria-label="Featured discount campaign"
    >
        <img
            v-if="campaign.background_url"
            class="countdown-background"
            :src="campaign.background_url"
            alt=""
            width="1600"
            height="533"
            decoding="async"
        />

        <div
            v-if="campaign.background_url"
            class="countdown-overlay"
            :style="{ opacity: overlayOpacity }"
            aria-hidden="true"
        />

        <div class="countdown-content">
            <div class="campaign-heading">
                <span class="countdown-label">
                    {{ countdown.title }}
                </span>

                <h2>{{ campaign.campaign_name }}</h2>
            </div>

            <div
                class="countdown-units"
                role="timer"
                aria-live="off"
            >
                <div
                    v-for="unit in countdown.units"
                    :key="unit.label"
                    class="countdown-unit"
                >
                    <strong>
                        {{ String(unit.value).padStart(2, '0') }}
                    </strong>

                    <span>{{ unit.label }}</span>
                </div>
            </div>
        </div>
    </section>
    </Teleport>

    <Transition name="countdown-dock">
        <section
        v-if="campaign && countdown && props.docked"
        class="campaign-countdown countdown-docked"
        :class="{ 'has-background': campaign.background_url }"
        aria-label="Featured discount campaign"
    >
        <img
            v-if="campaign.background_url"
            class="countdown-background"
            :src="campaign.background_url"
            alt=""
            width="1600"
            height="533"
            decoding="async"
        />

        <div
            v-if="campaign.background_url"
            class="countdown-overlay"
            :style="{ opacity: overlayOpacity }"
            aria-hidden="true"
        />

        <div class="countdown-content">
            <div class="campaign-heading">
                <span class="countdown-label">
                    {{ countdown.title }}
                </span>

                <h2>{{ campaign.campaign_name }}</h2>
            </div>

            <div
                class="countdown-units"
                role="timer"
                aria-live="off"
            >
                <div
                    v-for="unit in countdown.units"
                    :key="unit.label"
                    class="countdown-unit"
                >
                    <strong>
                        {{ String(unit.value).padStart(2, '0') }}
                    </strong>

                    <span>{{ unit.label }}</span>
                </div>
            </div>
        </div>
    </section>
    </Transition>
</template>

<style scoped>
.campaign-countdown {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    width: 100%;
    min-height: 140px;
    border-radius: 14px;
    background: #18231f;
    color: #fff;
    margin-bottom: var(--space-4, 16px);
}

.countdown-background,
.countdown-overlay {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
}

.countdown-background {
    object-fit: cover;
    object-position: center;
    z-index: -2;
}

.countdown-overlay {
    background: #000;
    z-index: -1;
}

.countdown-content {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    padding: 26px clamp(20px, 4vw, 60px);
    min-height: 140px;
}

.campaign-heading {
    min-width: 0;
    display: grid;
    gap: 6px;
    overflow-wrap: anywhere;
    text-shadow: 0 2px 6px #0009;
}

.countdown-label {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: .12em;
    text-transform: uppercase;
}

.campaign-heading h2 {
    margin: 0;
    color: #fff;
    font-size: clamp(20px, 2.5vw, 34px);
    font-weight: 700;
    line-height: 1.25;
}

.countdown-units {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    flex-shrink: 0;
}

.countdown-unit {
    min-width: 76px;
    display: grid;
    justify-items: center;
    gap: 5px;
    padding: 12px;
    border: 1px solid #ffffff40;
    border-radius: 10px;
    background: #0004;
    backdrop-filter: blur(5px);
}

.countdown-unit strong {
    font-size: clamp(24px, 3vw, 38px);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    line-height: 1;
}

.countdown-unit span {
    font-size: 10px;
    letter-spacing: .05em;
    text-transform: uppercase;
}

@media (max-width: 700px) {
    .campaign-countdown {
        border-radius: 10px;
    }

    .countdown-content {
        flex-direction: column;
        justify-content: center;
        text-align: center;
        gap: 14px;
        padding: 20px 12px;
    }

    .countdown-units {
        width: min(100%, 360px);
        gap: 6px;
    }

    .countdown-unit {
        min-width: 0;
        padding: 10px 4px;
        border-radius: 7px;
    }

    .countdown-unit strong {
        font-size: 25px;
    }

    .countdown-unit span {
        font-size: 9px;
    }
}

/* Compact global promotional strip. */
.campaign-countdown {
    box-sizing: border-box;
    min-height: 0;
    border-radius: 0;
    margin: 0;
    background: linear-gradient(
        115deg,
        var(--color-primary-hover, #15305b),
        var(--color-primary, #0b1d3a)
    );
    color: var(--color-on-primary, #fff);
    border-top: 1px solid var(--color-accent, #ffffff40);
}

.campaign-countdown.has-background {
    background: #18231f;
    color: #fff;
}

.countdown-content {
    box-sizing: border-box;
    width: min(var(--container-store, 1440px), 94%);
    margin: 0 auto;
    min-height: 0;
    padding: 10px 12px;
    gap: 16px;
}

.campaign-heading {
    gap: 3px;
}

.campaign-countdown .campaign-heading h2 {
    color: inherit;
    font-size: clamp(15px, 2vw, 23px);
}

.countdown-label {
    font-size: 10px;
}

.countdown-units {
    gap: 6px;
}

.countdown-unit {
    box-sizing: border-box;
    min-width: 58px;
    padding: 6px 8px;
    gap: 3px;
    border-radius: 6px;
}

.countdown-unit strong {
    font-size: 22px;
}

.countdown-unit span {
    font-size: 9px;
}

@media (max-width: 700px) {
    .countdown-content {
        flex-direction: row;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px;
        padding: 8px 4px;
    }

    .campaign-heading {
        text-align: center;
    }

    .countdown-units {
        width: auto;
        max-width: 100%;
        gap: 4px;
    }

    .countdown-unit {
        min-width: 48px;
        padding: 5px 4px;
    }

    .countdown-unit strong {
        font-size: 19px;
    }

    .countdown-unit span {
        font-size: 8px;
    }
}

/* Full-sized banner in its normal page position. */
.campaign-countdown.countdown-inline {
    min-height: 140px;
    border-radius: 14px;
}

.countdown-inline .countdown-content {
    width: 100%;
    min-height: 140px;
    padding: 24px clamp(16px, 4vw, 60px);
    gap: 24px;
}

.countdown-inline .campaign-heading h2 {
    font-size: clamp(20px, 3vw, 32px);
}

.countdown-inline .countdown-unit {
    min-width: 68px;
    padding: 10px 12px;
}

.countdown-inline .countdown-unit strong {
    font-size: clamp(24px, 3vw, 36px);
}

.countdown-inline .countdown-unit span {
    font-size: 10px;
}

/* Compact banner floats below the sticky navigation.
   Absolute positioning prevents page layout jumps. */
.campaign-countdown.countdown-docked {
    position: absolute;
    top: 100%;
    left: 0;
    width: 100%;
    border-radius: 0;
    box-shadow: 0 5px 15px rgb(0 0 0 / 12%);
    transform-origin: top center;
}

.countdown-dock-enter-active,
.countdown-dock-leave-active {
    transition:
        opacity 300ms ease,
        transform 300ms cubic-bezier(.22, 1, .36, 1);
}

.countdown-dock-enter-from,
.countdown-dock-leave-to {
    opacity: 0;
    transform: translateY(-10px) scaleY(.92);
}

.countdown-dock-enter-to,
.countdown-dock-leave-from {
    opacity: 1;
    transform: translateY(0) scaleY(1);
}

@media (max-width: 700px) {
    .countdown-inline .countdown-content {
        flex-direction: column;
        justify-content: center;
        padding: 16px 8px;
        gap: 12px;
    }

    .countdown-inline .countdown-unit {
        min-width: 48px;
        padding: 8px 5px;
    }

    .countdown-inline .countdown-unit strong {
        font-size: 24px;
    }

    .countdown-inline .countdown-unit span {
        font-size: 8px;
    }
}

@media (max-height: 480px) and (orientation: landscape) {
    .campaign-countdown.countdown-docked {
        display: none;
    }
}

@media (prefers-reduced-motion: reduce) {
    .countdown-dock-enter-active,
    .countdown-dock-leave-active {
        transition: none;
    }
}

/* Automatic seasonal countdown themes */

.campaign-countdown:not(.has-background) {
    --countdown-bg: linear-gradient(
        120deg,
        var(--color-primary, #0b1d3a),
        var(--color-primary-hover, #15305b)
    );

    --countdown-accent: #c4d7f2;
    --countdown-text: #ffffff;
    --countdown-card: rgb(255 255 255 / 12%);
    --countdown-border: rgb(255 255 255 / 24%);
    --countdown-pattern: rgb(255 255 255 / 8%);

    background: var(--countdown-bg);
    color: var(--countdown-text);
    border-color: var(--countdown-border);
}

/* Christmas */
:global([data-website-theme="christmas"] .campaign-countdown:not(.has-background)) {
    --countdown-bg: linear-gradient(
        115deg,
        #103b29 0%,
        #205b3d 48%,
        #791f2b 100%
    );
    --countdown-accent: #f5d58a;
    --countdown-border: rgb(245 213 138 / 35%);
}

/* New Year */
:global([data-website-theme="new-year"] .campaign-countdown:not(.has-background)) {
    --countdown-bg: linear-gradient(
        115deg,
        #11101c,
        #33283f 55%,
        #715321
    );
    --countdown-accent: #f6d477;
    --countdown-border: rgb(246 212 119 / 35%);
}

/* Ramadan */

:global([data-website-theme="ramadan"] .campaign-countdown:not(.has-background)) {
    --countdown-bg: linear-gradient(
        115deg,
        #102856,
        #193d82 55%,
        #294e8e
    );

    --countdown-text: #ffffff;
    --countdown-accent: #e1c891;
    --countdown-card: rgb(225 200 145 / 12%);
    --countdown-border: rgb(225 200 145 / 38%);
    --countdown-pattern: rgb(225 200 145 / 10%);
}


/* Eid */

:global([data-website-theme="eid"] .campaign-countdown:not(.has-background)) {
    --countdown-bg: linear-gradient(
        115deg,
        #102856,
        #193d82 55%,
        #294e8e
    );

    --countdown-text: #ffffff;
    --countdown-accent: #e1c891;
    --countdown-card: rgb(225 200 145 / 12%);
    --countdown-border: rgb(225 200 145 / 38%);
    --countdown-pattern: rgb(225 200 145 / 10%);
}


/* Valentine's Day */
:global([data-website-theme="valentines-day"] .campaign-countdown:not(.has-background)) {
    --countdown-bg: linear-gradient(
        115deg,
        #68162f,
        #9d3053 60%,
        #b83d65
    );
    --countdown-accent: #ffd1df;
    --countdown-border: rgb(255 209 223 / 35%);
}

/* Sinhala and Tamil New Year */
:global([data-website-theme="sinhala-tamil-new-year"] .campaign-countdown:not(.has-background)) {
    --countdown-bg: linear-gradient(
        115deg,
        #fff0d2,
        #f9e3c3 45%,
        #e2ecd4
    );
    --countdown-text: #49301e;
    --countdown-accent: #80441d;
    --countdown-card: rgb(255 255 255 / 55%);
    --countdown-border: rgb(128 68 29 / 24%);
    --countdown-pattern: rgb(128 68 29 / 7%);
}

/* Subtle decorative texture */
.campaign-countdown:not(.has-background)::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;

    background-image:
        radial-gradient(
            circle at 12% 25%,
            var(--countdown-pattern),
            transparent 35%
        ),
        radial-gradient(
            circle at 85% 70%,
            var(--countdown-pattern),
            transparent 40%
        ),
        radial-gradient(
            var(--countdown-pattern) 1px,
            transparent 1px
        );

    background-size:
        100% 100%,
        100% 100%,
        22px 22px;
}

/* Decorative accent line */
.campaign-countdown:not(.has-background)::after {
    content: "";
    position: absolute;
    inset: auto 0 0;
    height: 2px;
    pointer-events: none;

    background: linear-gradient(
        90deg,
        transparent,
        var(--countdown-accent),
        transparent
    );
    opacity: .65;
}

/* Campaign typography */
.campaign-countdown:not(.has-background)
.campaign-heading h2 {
    color: var(--countdown-text);
    text-shadow: none;
}

.campaign-countdown:not(.has-background)
.countdown-label {
    color: var(--countdown-accent);
    font-weight: 700;
    letter-spacing: .12em;
}

/* Premium translucent countdown cards */
.campaign-countdown:not(.has-background)
.countdown-unit {
    background: var(--countdown-card);
    border: 1px solid var(--countdown-border);
    color: var(--countdown-text);

    box-shadow:
        inset 0 1px 0 rgb(255 255 255 / 12%),
        0 3px 10px rgb(0 0 0 / 8%);
}

.campaign-countdown:not(.has-background)
.countdown-unit strong {
    color: var(--countdown-text);
    font-variant-numeric: tabular-nums;
    text-shadow: none;
}

.campaign-countdown:not(.has-background)
.countdown-unit span {
    color: var(--countdown-accent);
    font-weight: 600;
    opacity: 1;
}

/* Preserve compact sticky presentation */
.campaign-countdown.countdown-docked:not(.has-background)
.countdown-unit {
    box-shadow: none;
}


/* Storefront countdown desktop typography */
@media (min-width: 901px) {
    .campaign-countdown.countdown-inline .campaign-heading h2 {
        font-size: clamp(28px, 3vw, 38px);
    }

    .countdown-inline .countdown-label {
        font-size: 12px;
    }

    .countdown-inline .countdown-unit {
        min-width: 84px;
        padding: 12px 14px;
    }

    .countdown-inline .countdown-unit strong {
        font-size: clamp(30px, 3vw, 42px);
    }

    .countdown-inline .countdown-unit span {
        font-size: 11px;
    }
}


/* Balanced mobile countdown */
@media (max-width: 700px) {
    .campaign-countdown.countdown-docked {
        min-height: 0;
        margin: 0;
    }

    .countdown-docked .countdown-content {
        width: 100%;
        min-height: 60px;
        flex-direction: row;
        flex-wrap: nowrap;
        justify-content: space-between;
        align-items: center;
        padding: 7px 10px;
        gap: 8px;
    }

    .countdown-docked .campaign-heading {
        flex: 1;
        min-width: 0;
        text-align: center;
        gap: 4px;
    }

    .countdown-docked .countdown-label {
        display: block;
        font-size: 9px;
        letter-spacing: .1em;
    }

    .campaign-countdown.countdown-docked
    .campaign-heading h2 {
        font-size: clamp(11px, 3.5vw, 15px);
        line-height: 1.25;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .countdown-docked .countdown-units {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        flex-shrink: 0;
        width: auto;
        gap: 4px;
    }

    .countdown-docked .countdown-unit {
        display: grid;
        justify-items: center;
        min-width: clamp(34px, 12vw, 50px);
        padding: 6px 3px;
        gap: 4px;
        border-radius: 5px;
    }

    .countdown-docked .countdown-unit strong {
        font-size: clamp(16px, 4.5vw, 20px);
        line-height: 1;
    }

    .countdown-docked .countdown-unit span {
        font-size: clamp(6px, 1.8vw, 8px);
        white-space: nowrap;
        letter-spacing: 0;
    }
}

@media (max-width: 350px) {
    .countdown-docked .countdown-content {
        padding-inline: 6px;
        gap: 5px;
    }

    .countdown-docked .countdown-units {
        gap: 3px;
    }

    .countdown-docked .countdown-label {
        font-size: 8px;
    }
}

</style>
