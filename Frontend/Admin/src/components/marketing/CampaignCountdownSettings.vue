<script setup>
import {
    computed,
    nextTick,
    onMounted,
    onBeforeUnmount,
    ref,
    watch
} from 'vue'

import Cropper from 'cropperjs'
import 'cropperjs/dist/cropper.css'

import api from '@/api/axios'
import { getMediaUrl } from '@/utils/mediaUrl'
import { hasPermission } from '@/auth/authorization'

const props = defineProps({
    campaign: { type: Object, required: true }
})

const canUpdate = computed(() =>
    hasPermission('discount_campaigns.update')
)

const opacity = ref(45)
const featured = ref(false)
const background = ref('')
const selectedFile = ref(null)
const removeBackground = ref(false)

function useThemeBackground() {
    selectedFile.value = null
    removeBackground.value = true

    if (previewUrl.value) {
        URL.revokeObjectURL(previewUrl.value)
        previewUrl.value = ''
    }
}

const cropSource = ref('')
const cropImage = ref(null)
const cropOpen = ref(false)

const previewUrl = ref('')
const busy = ref(false)
const error = ref('')
const success = ref('')
const now = ref(Date.now())

let cropper = null
let timer = null

watch(() => props.campaign, campaign => {
    opacity.value = Number(
        campaign.countdown_overlay_opacity ?? 45
    )

    featured.value =
        Number(campaign.countdown_featured_slot) === 1

    background.value =
        campaign.countdown_background_url || ''
}, { immediate: true })

const imageUrl = computed(() =>
    removeBackground.value ? '' : previewUrl.value ||
    (background.value
        ? getMediaUrl(background.value)
        : '')
)

const preview = computed(() => {
    const start = new Date(
        props.campaign.start_date
    ).getTime()

    const end = new Date(
        props.campaign.end_date
    ).getTime() + 1

    const upcoming = now.value < start

    const eligible =
        ['active', 'scheduled'].includes(
            props.campaign.status
        ) &&
        Number.isFinite(start) &&
        Number.isFinite(end) &&
        now.value < end

    const target = upcoming ? start : end

    const total = eligible
        ? Math.max(
            0,
            Math.ceil((target - now.value) / 1000)
        )
        : 0

    return {
        eligible,
        title: eligible
            ? upcoming
                ? 'Sale Starts In'
                : 'Sale Ends In'
            : 'Countdown inactive',
        units: [
            {
                label: 'Days',
                value: Math.floor(total / 86400)
            },
            {
                label: 'Hours',
                value: Math.floor(total / 3600) % 24
            },
            {
                label: 'Minutes',
                value: Math.floor(total / 60) % 60
            },
            {
                label: 'Seconds',
                value: total % 60
            }
        ]
    }
})

function closeCrop() {
    cropper?.destroy()
    cropper = null

    cropOpen.value = false

    if (cropSource.value) {
        URL.revokeObjectURL(cropSource.value)
        cropSource.value = ''
    }
}

async function chooseImage(event) {
    const file = event.target.files?.[0]
    event.target.value = ''

    if (!file) return

    error.value = ''
    success.value = ''

    if (
        !['image/jpeg', 'image/png', 'image/webp']
            .includes(file.type) ||
        file.size > 5 * 1024 * 1024
    ) {
        error.value =
            'Select a JPG, PNG or WebP image under 5 MB.'
        return
    }

    closeCrop()

    cropSource.value = URL.createObjectURL(file)
    cropOpen.value = true

    await nextTick()

    if (!cropImage.value) return

    cropper = new Cropper(cropImage.value, {
        aspectRatio: 1600 / 533,
        viewMode: 1,
        autoCropArea: 1,
        responsive: true,
        background: false
    })
}

function applyCrop() {
    const canvas = cropper?.getCroppedCanvas({
        width: 1600,
        height: 533,
        imageSmoothingQuality: 'high',
        fillColor: '#151515'
    })

    if (!canvas) return

    canvas.toBlob(blob => {
        if (!blob || blob.size > 5 * 1024 * 1024) {
            error.value = 'Unable to crop the image.'
            return
        }

        if (previewUrl.value) {
            URL.revokeObjectURL(previewUrl.value)
        }

        selectedFile.value = new File(
            [blob],
            'countdown-background.jpg',
            { type: 'image/jpeg' }
        )

        removeBackground.value = false
        previewUrl.value = URL.createObjectURL(blob)

        closeCrop()
    }, 'image/jpeg', 0.92)
}

async function saveCountdown() {
    if (busy.value || !canUpdate.value) return

    error.value = ''
    success.value = ''

    if (featured.value && !preview.value.eligible) {
        error.value =
            'Save an active or scheduled campaign first.'
        return
    }

    busy.value = true

    try {
        const endpoint =
            `/discount-campaigns/${props.campaign.id}/countdown`

        if (selectedFile.value) {
            const payload = new FormData()

            payload.append(
                'image',
                selectedFile.value
            )

            const response = await api.post(
                `${endpoint}/background`,
                payload
            )

            background.value =
                response.data.data.countdown_background_url

            selectedFile.value = null

            if (previewUrl.value) {
                URL.revokeObjectURL(previewUrl.value)
                previewUrl.value = ''
            }
        }

        await api.patch(endpoint, {
            overlay_opacity: Number(opacity.value),
            featured: featured.value,
            remove_background: removeBackground.value
        })

        if (removeBackground.value) {
            background.value = ''
            removeBackground.value = false
        }

        success.value = 'Countdown settings saved.'
    } catch (err) {
        error.value =
            err.response?.data?.message ||
            'Unable to save countdown settings.'
    } finally {
        busy.value = false
    }
}

onMounted(() => {
    timer = setInterval(() => {
        now.value = Date.now()
    }, 1000)
})

onBeforeUnmount(() => {
    clearInterval(timer)
    closeCrop()

    if (previewUrl.value) {
        URL.revokeObjectURL(previewUrl.value)
    }
})
</script>

<template>
    <div class="countdown-settings">
        <p class="countdown-help">
            Configure the countdown displayed below
            the navigation bar across the storefront.
        </p>

        <div class="countdown-field">
            <label>Background image (optional)</label>

            <small>
                Without an image, the countdown follows
                the active storefront theme.
            </small>

            <button
                v-if="imageUrl"
                type="button"
                :disabled="busy || !canUpdate"
                @click="useThemeBackground"
            >
                Remove image and use active theme
            </button>

            <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                :disabled="busy || !canUpdate"
                @change="chooseImage"
            />

            <small>
                1600 × 533 px · JPG, PNG or WebP · Maximum 5 MB
            </small>

            <div class="image-notice">
                Use a dark background image.
                Avoid white or light-coloured images
                so the countdown remains clearly visible.
            </div>
        </div>

        <div v-if="imageUrl" class="countdown-field">
            <label for="countdown-opacity">
                Dark overlay opacity: {{ opacity }}%
            </label>

            <input
                id="countdown-opacity"
                v-model.number="opacity"
                type="range"
                min="30"
                max="80"
                step="5"
                :disabled="busy || !canUpdate"
            />
        </div>

        <div class="countdown-field">
            <label>Live storefront preview</label>
            <small v-if="!imageUrl">
                Illustrative preview. The storefront uses
                its actual active theme colours.
            </small>

            <div class="countdown-preview">
                <img
                    v-if="imageUrl"
                    :src="imageUrl"
                    alt=""
                />

                <div
                    v-if="imageUrl"
                    class="preview-overlay"
                    :style="{ opacity: opacity / 100 }"
                />

                <div class="preview-content">
                    <div class="preview-heading">
                        <small>{{ preview.title }}</small>

                        <strong>
                            {{ campaign.campaign_name }}
                        </strong>
                    </div>

                    <div class="preview-units">
                        <div
                            v-for="unit in preview.units"
                            :key="unit.label"
                            class="preview-unit"
                        >
                            <strong>
                                {{ String(unit.value).padStart(2, '0') }}
                            </strong>

                            <small>{{ unit.label }}</small>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <label class="featured-option">
            <input
                v-model="featured"
                type="checkbox"
                :disabled="busy || !canUpdate"
            />

            <span>
                <strong>
                    Feature this campaign on the storefront
                </strong>

                <small>
                    Only one campaign can be featured.
                    Selecting this campaign replaces the
                    previously selected campaign.
                </small>
            </span>
        </label>

        <p class="countdown-help">
            The countdown uses the saved campaign dates
            in Sri Lanka time. Save campaign date or status
            changes before configuring its countdown.
        </p>

        <p v-if="error" class="countdown-error" role="alert">
            {{ error }}
        </p>

        <p v-if="success" class="countdown-success" role="status">
            {{ success }}
        </p>

        <button
            type="button"
            class="countdown-save"
            :disabled="busy || !canUpdate"
            @click="saveCountdown"
        >
            {{ busy ? 'Saving...' : 'Save countdown settings' }}
        </button>

        <Teleport to="body">
            <div
                v-if="cropOpen"
                class="countdown-modal"
                @click.self="closeCrop"
                @keydown.esc="closeCrop"
            >
                <div
                    class="countdown-dialog"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Crop countdown background"
                >
                    <h2>Crop countdown background</h2>

                    <p>
                        Adjust the image to the fixed
                        1600 × 533 banner size.
                    </p>

                    <div class="crop-container">
                        <img
                            ref="cropImage"
                            :src="cropSource"
                            alt="Background image to crop"
                        />
                    </div>

                    <div class="crop-actions">
                        <button
                            type="button"
                            @click="closeCrop"
                        >
                            Cancel
                        </button>

                        <button
                            type="button"
                            class="countdown-save"
                            @click="applyCrop"
                        >
                            Apply crop
                        </button>
                    </div>
                </div>
            </div>
        </Teleport>
    </div>
</template>

<style scoped>
.countdown-settings {
    display: grid;
    gap: 20px;
}

.countdown-field {
    display: grid;
    gap: 9px;
}

.countdown-field > label {
    font-size: 14px;
    font-weight: 600;
}

.countdown-help,
.countdown-field > small,
.featured-option small {
    font-size: 13px;
    color: #64748b;
    line-height: 1.6;
}

.image-notice {
    padding: 12px 14px;
    border: 1px solid #fcd34d;
    border-radius: 8px;
    background: #fffbeb;
    color: #92400e;
    font-size: 13px;
}

.countdown-preview {
    position: relative;
    overflow: hidden;
    aspect-ratio: 1600 / 533;
    min-height: 155px;
    border-radius: 10px;
    background: #18231f;
    color: white;
}

.countdown-preview > img,
.preview-overlay {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
}

.countdown-preview > img {
    object-fit: cover;
}

.preview-overlay {
    background: black;
}

.preview-content {
    position: relative;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    padding: 20px;
}

.preview-heading {
    display: grid;
    gap: 6px;
    min-width: 0;
    overflow-wrap: anywhere;
}

.preview-heading > strong {
    font-size: clamp(16px, 2vw, 28px);
}

.preview-units {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 7px;
}

.preview-unit {
    display: grid;
    gap: 5px;
    text-align: center;
    padding: 10px;
    border: 1px solid #ffffff40;
    border-radius: 7px;
    background: #ffffff18;
}

.preview-unit strong {
    font-size: clamp(18px, 2.5vw, 30px);
    font-variant-numeric: tabular-nums;
}

.preview-unit small {
    font-size: 10px;
    text-transform: uppercase;
}

.featured-option {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 14px;
    border: 1px solid #dbe2ea;
    border-radius: 8px;
}

.featured-option span {
    display: grid;
    gap: 5px;
}

.countdown-save {
    justify-self: start;
    border: 0;
    border-radius: 8px;
    padding: 11px 18px;
    background: var(--primary-color, #1e293b);
    color: white;
    font-weight: 600;
    cursor: pointer;
}

.countdown-save:disabled {
    opacity: .5;
    cursor: not-allowed;
}

.countdown-error {
    color: #b91c1c;
    font-size: 14px;
}

.countdown-success {
    color: #15803d;
    font-size: 14px;
}

.countdown-modal {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: grid;
    place-items: center;
    padding: 20px;
    background: #0009;
}

.countdown-dialog {
    width: min(760px, 100%);
    max-height: 90vh;
    overflow: auto;
    padding: 24px;
    border-radius: 12px;
    background: white;
    color: #1e293b;
}

.crop-container {
    max-height: 55vh;
    margin: 20px 0;
}

.crop-container img {
    display: block;
    max-width: 100%;
}

.crop-actions {
    display: flex;
    justify-content: flex-end;
    gap: 12px;
}

@media (max-width: 700px) {
    .preview-content {
        flex-direction: column;
        justify-content: center;
        text-align: center;
        gap: 10px;
        padding: 12px;
    }

    .countdown-preview {
        min-height: 210px;
    }

    .preview-unit {
        padding: 8px;
    }
}
</style>
