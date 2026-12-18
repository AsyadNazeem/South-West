<script setup>
import { computed, ref, watch, nextTick, onBeforeUnmount } from 'vue'
import Cropper from 'cropperjs'
import 'cropperjs/dist/cropper.css'
import { ArrowDown, ArrowUp, Upload, Trash2 } from 'lucide-vue-next'
import { comboApi } from '@/api/comboOfferApi'
import ComboPreview from './ComboPreview.vue'
import { imageError, move, same } from './comboHelpers.js'

const props = defineProps({ images: Array, edit: Boolean, busy: Boolean, mutate: Function, reset: Number })
const emit = defineEmits(['dirty'])
const localAlt = ref({})
const progress = ref(null)
const uploadError = ref('')
const uploading = ref(false)
const cover = computed(() => props.images.find(image => image.is_cover))
const gallery = computed(() => props.images.filter(image => !image.is_cover))
const imageRows = computed(() => [cover.value ?? { id: 'empty-cover', is_cover: true }, ...gallery.value])
const dirty = computed(() => props.images.some(image => (localAlt.value[image.id] ?? '') !== (image.alt_text ?? '')))

watch(() => props.images, (images, previous) => {
  const edits = localAlt.value
  localAlt.value = Object.fromEntries(images.map(image => {
    const old = previous?.find(row => same(row.id, image.id))
    const retained = old && edits[image.id] !== (old.alt_text ?? '')
    return [String(image.id), retained ? edits[image.id] : image.alt_text ?? '']
  }))
}, { immediate: true })
watch(() => props.reset, () => {
  localAlt.value = Object.fromEntries(props.images.map(row => [row.id, row.alt_text ?? '']))
})
watch(dirty, value => emit('dirty', 'image-alt', value))

function validCoverDimensions(width, height) {
  return width >= 800 &&
    height >= 400 &&
    width === height * 2
}

// Cover image cropping
const cropOpen = ref(false)
const cropUrl = ref('')
const cropElement = ref(null)
const cropReady = ref(false)
const cropError = ref('')
const cropProcessing = ref(false)
const cropDimensions = ref('')
let cropper = null
let cropFile = null
let disposed = false

function closeCrop() {
  cropper?.destroy()
  cropper = null

  if (cropUrl.value) URL.revokeObjectURL(cropUrl.value)

  cropUrl.value = ''
  cropFile = null
  cropReady.value = false
  cropError.value = ''
  cropOpen.value = false
}

onBeforeUnmount(() => {
  disposed = true
  closeCrop()
})

async function inspectImage(file) {
  const url = URL.createObjectURL(file)

  try {
    const image = new Image()
    image.src = url
    await image.decode()

    return {
      width: image.naturalWidth,
      height: image.naturalHeight
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function openCrop(file, dimensions) {
  closeCrop()

  cropFile = file
  cropUrl.value = URL.createObjectURL(file)
  cropDimensions.value = `${dimensions.width} × ${dimensions.height}px`
  cropOpen.value = true

  await nextTick()

  try {
    await cropElement.value.decode()

    if (disposed || !cropOpen.value) return

    cropper = new Cropper(cropElement.value, {
      aspectRatio: 2,
      viewMode: 1,
      dragMode: 'move',
      autoCropArea: 1,
      responsive: true,
      restore: false,
      guides: true,
      center: true,
      background: true,
      movable: true,
      zoomable: true,
      cropBoxMovable: true,
      cropBoxResizable: true,
      toggleDragModeOnDblclick: false,
      ready() {
        cropReady.value = true
      }
    })
  } catch {
    closeCrop()
    uploadError.value = 'Unable to open the image cropper.'
  }
}

function zoomCrop(amount) {
  cropper?.zoom(amount)
}

function resetCrop() {
  cropper?.reset()
}

async function confirmCrop() {
  if (!cropper || !cropReady.value || cropProcessing.value) return
  if (props.busy || !props.edit || uploading.value) return

  cropError.value = ''
  cropProcessing.value = true

  try {
    const data = cropper.getData()

    if (data.width < 800 || data.height < 400) {
      cropError.value = 'The selected area is too small. Zoom out or enlarge the crop area.'
      return
    }

    // Never upscale beyond the selected source area.
    const height = Math.min(
      600,
      Math.floor(data.width / 2),
      Math.floor(data.height)
    )

    const width = height * 2

    const canvas = cropper.getCroppedCanvas({
      width,
      height,
      fillColor: '#ffffff',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high'
    })

    if (!canvas) throw new Error('Unable to crop image.')

    const blob = await new Promise(resolve =>
      canvas.toBlob(resolve, 'image/jpeg', 0.92)
    )

    if (!blob) throw new Error('Unable to create cropped image.')
    if (disposed || !cropOpen.value || !cropFile) return

    const filename = cropFile.name.replace(/\.[^.]+$/, '')

    const file = new File(
      [blob],
      `${filename}-cover.jpg`,
      { type: 'image/jpeg' }
    )

    const error = imageError(file)

    if (error) {
      cropError.value = error
      return
    }

    if (props.busy || !props.edit) return

    if (cover.value && !window.confirm('Replace the current cover image?')) return

    closeCrop()
    await uploadFiles([file], 'cover')

  } catch (error) {
    if (cropOpen.value) {
      cropError.value = error.message || 'Unable to crop image.'
    } else {
      uploadError.value = error.message || 'Unable to upload image.'
    }
  } finally {
    cropProcessing.value = false
  }
}

async function uploadFiles(files, role) {
  if (disposed || props.busy || !props.edit || uploading.value) return

  uploading.value = true

  try {
    for (const [index, file] of files.entries()) {
      progress.value = {
        index: index + 1,
        total: files.length,
        percent: 0
      }

      const ok = await props.mutate((id, revision) =>
        comboApi.upload(id, revision, file, role, event => {
          if (event.total && progress.value) {
            progress.value.percent = Math.round(
              event.loaded / event.total * 100
            )
          }
        })
      )

      if (!ok) break
    }
  } finally {
    progress.value = null
    uploading.value = false
  }
}

async function upload(event, role) {
  const files = [...event.target.files]
  event.target.value = ''

  if (props.busy || !props.edit || uploading.value ||
      cropOpen.value || !files.length) return

  uploadError.value = files.map(imageError).find(Boolean) || ''

  if (role === 'gallery' && gallery.value.length + files.length > 9) {
    uploadError.value = 'The gallery can hold up to nine images.'
  }

  if (uploadError.value) return

  if (role === 'cover') {
    let dimensions
    uploading.value = true

    try {
      dimensions = await inspectImage(files[0])
    } catch {
      uploadError.value = 'Unable to read the selected image.'
      return
    } finally {
      uploading.value = false
    }

    if (disposed || props.busy || !props.edit) return

    const { width, height } = dimensions

    if (width < 800 || height < 400) {
      uploadError.value = 'Image resolution is too small. Use an image of at least 800 × 400px.'
      return
    }

    if (!validCoverDimensions(width, height)) {
      await openCrop(files[0], dimensions)
      return
    }

    if (cover.value && !window.confirm('Replace the current cover image?')) return
  }

  await uploadFiles(files, role)
}

async function saveAlt(image) {
  if (await props.mutate((id, revision) => comboApi.imageAlt(id, revision, image.id, localAlt.value[image.id]))) {
    localAlt.value[image.id] = props.images.find(row => same(row.id, image.id))?.alt_text ?? ''
  }
}

function windowConfirmRemove(image) {  if (window.confirm('Remove this offer image?')) props.mutate((id, revision) => comboApi.imageDelete(id, revision, image.id))}
function reorder(index, shift) {
  const ordered = move(gallery.value, index, shift)
  if (ordered !== gallery.value) props.mutate((id, revision) => comboApi.imageOrder(id, revision, ordered.map(row => row.id)))
}
</script>

<template>
  <section class="co-panel co-stack" aria-labelledby="combo-images-title">
    <div class="co-section-head"><div><h2 id="combo-images-title">Offer images</h2><p class="co-muted">Cover: 2:1 landscape, recommended 1200 × 600px, minimum 800 × 400px. Up to nine gallery images. JPG or PNG, up to 5 MiB each.</p></div></div>
    <p v-if="uploadError" class="co-note error" role="alert">{{ uploadError }}</p>
    <div v-if="progress" class="co-line" role="status">
      <span class="co-muted">{{ progress.percent === 100 ? 'Processing' : 'Uploading' }} image {{ progress.index }} of {{ progress.total }}</span>
      <progress :value="progress.percent" max="100" aria-label="Image upload progress"></progress>
    </div>
    <div class="co-grid co-image-grid">
      <article v-for="(image, index) in imageRows" :key="image.id" class="co-record co-image-card co-stack">
        <h3>{{ image.is_cover ? 'Cover' : `Gallery image ${index}` }}</h3>
        <ComboPreview :preview="image.preview" :alt="image.alt_text || (image.is_cover ? 'Offer cover' : 'Gallery image')" />
        <p v-if="image.preview" class="co-muted">{{ image.preview.width }} × {{ image.preview.height }} · WebP</p>
        <p v-else class="co-muted">{{ image.id === 'empty-cover' ? 'A cover is required for readiness.' : 'Image preview unavailable.' }}</p>
        <label v-if="edit && image.is_cover"
          class="co-btn co-upload-button"
          :class="{ 'co-disabled': busy || uploading }">
          <Upload :size="15" />
          {{ cover ? 'Replace cover' : 'Upload cover' }}
          <input type="file" accept="image/jpeg,image/png"
            :disabled="busy || uploading"
            @change="upload($event, 'cover')">
        </label>
        <template v-if="edit && image.id !== 'empty-cover'">
          <label class="co-field">Alternative text
            <input v-model="localAlt[image.id]" maxlength="255" :disabled="busy || uploading">
          </label>
          <div class="co-actions">
            <button class="co-btn" type="button" :disabled="busy || uploading || localAlt[image.id] === (image.alt_text ?? '')"
              @click="saveAlt(image)">Save alt text</button>
            <template v-if="!image.is_cover">
              <button type="button" class="co-btn" :disabled="busy || uploading || !validCoverDimensions(image.preview?.width, image.preview?.height)" title="Cover images must be 2:1 landscape and at least 800 × 400px" @click="mutate((id, revision) => comboApi.cover(id, revision, image.id))">Use as cover</button>
              <button type="button" class="co-btn" :aria-label="`Move gallery image ${index} up`" :disabled="busy || uploading || index === 1" @click="reorder(index - 1, -1)"><ArrowUp :size="15" /></button>
              <button type="button" class="co-btn" :aria-label="`Move gallery image ${index} down`" :disabled="busy || uploading || index === gallery.length" @click="reorder(index - 1, 1)"><ArrowDown :size="15" /></button>
            </template>
            <button type="button" class="co-btn danger" :aria-label="image.is_cover ? 'Remove cover' : `Remove gallery image ${index}`"
              :disabled="busy || uploading" @click="windowConfirmRemove(image)"><Trash2 :size="15" /> Delete</button>
          </div>
        </template>
        <p v-else-if="image.alt_text" class="co-muted">{{ image.alt_text }}</p>
      </article>
      <label v-if="edit && gallery.length < 9"
        class="co-gallery-upload"
        :class="{ 'co-disabled': busy || uploading }">
        <Upload :size="24" />
        <strong>Upload gallery images</strong>
        <span>{{ gallery.length }} of 9 images uploaded</span>
        <small>JPG or PNG, up to 5 MiB each</small>
        <input type="file" accept="image/jpeg,image/png"
          multiple :disabled="busy || uploading"
          @change="upload($event, 'gallery')">
      </label>
    </div>

    <Teleport to="body">
      <div v-if="cropOpen"
        class="combo-crop-overlay"
        @click.self="!cropProcessing && closeCrop()">

        <section class="combo-crop-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="combo-crop-title"
          @keydown.esc="!cropProcessing && closeCrop()">

          <header class="combo-crop-header">
            <div>
              <h2 id="combo-crop-title">Crop cover image</h2>
              <p>Adjust your image to fit the 2:1 landscape ratio.</p>
            </div>

            <button type="button"
              class="combo-crop-close"
              aria-label="Close crop window"
              :disabled="cropProcessing"
              @click="closeCrop">×</button>
          </header>

          <div class="combo-crop-body">
            <div class="combo-crop-stage">
              <img ref="cropElement"
                :src="cropUrl"
                alt="Image to crop">
            </div>

            <div class="combo-crop-controls">
              <button type="button"
                :disabled="!cropReady || cropProcessing"
                @click="zoomCrop(-0.1)">− Zoom out</button>

              <button type="button"
                :disabled="!cropReady || cropProcessing"
                @click="zoomCrop(0.1)">+ Zoom in</button>

              <button type="button"
                :disabled="!cropReady || cropProcessing"
                @click="resetCrop">Reset</button>
            </div>

            <div class="combo-crop-info">
              <span>Original: {{ cropDimensions }}</span>
              <span>Aspect ratio: 2:1</span>
              <span>Minimum: 800 × 400px</span>
            </div>

            <p v-if="cropError"
              class="combo-crop-error"
              role="alert">{{ cropError }}</p>
          </div>

          <footer class="combo-crop-footer">
            <button type="button"
              :disabled="cropProcessing"
              @click="closeCrop">Cancel</button>

            <button type="button"
              class="primary"
              :disabled="!cropReady || cropProcessing || busy || !edit"
              @click="confirmCrop">
              {{ cropProcessing ? 'Processing...' : 'Crop & upload' }}
            </button>
          </footer>
        </section>
      </div>
    </Teleport>

  </section>
</template>


<style scoped>
.combo-crop-overlay {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(15, 23, 42, .65);
}

.combo-crop-modal {
  width: min(850px, 100%);
  max-height: 92vh;
  overflow-y: auto;
  background: var(--color-surface, #fff);
  color: var(--color-text-primary, #1e293b);
  border: 1px solid var(--color-border-light, #e2e8f0);
  border-radius: 10px;
  box-shadow: 0 20px 60px rgba(15, 23, 42, .2);
}

.combo-crop-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 20px 24px;
  border-bottom: 1px solid var(--color-border-light, #e2e8f0);
}

.combo-crop-header h2 {
  font-size: 18px;
  font-weight: 600;
  margin: 0 0 5px;
}

.combo-crop-header p {
  font-size: 13px;
  color: var(--color-text-secondary, #64748b);
  margin: 0;
}

.combo-crop-close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 24px;
  cursor: pointer;
}

.combo-crop-body {
  padding: 20px 24px;
}

.combo-crop-stage {
  width: 100%;
  height: min(420px, 48vh);
  overflow: hidden;
  background: #f1f5f9;
  border: 1px solid var(--color-border-light, #e2e8f0);
  border-radius: 6px;
}

.combo-crop-stage img {
  display: block;
  max-width: 100%;
}

.combo-crop-controls,
.combo-crop-info,
.combo-crop-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.combo-crop-controls {
  justify-content: center;
  margin-top: 16px;
}

.combo-crop-info {
  justify-content: space-between;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
  margin-top: 16px;
}

.combo-crop-footer {
  justify-content: flex-end;
  padding: 16px 24px;
  border-top: 1px solid var(--color-border-light, #e2e8f0);
}

.combo-crop-controls button,
.combo-crop-footer button {
  min-height: 38px;
  padding: 0 16px;
  border: 1px solid var(--color-border-light, #e2e8f0);
  border-radius: 6px;
  background: var(--color-surface, #fff);
  color: var(--color-text-primary, #334155);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.combo-crop-footer button.primary {
  background: var(--color-primary, #2859db);
  border-color: var(--color-primary, #2859db);
  color: #fff;
}

.combo-crop-modal button:disabled {
  opacity: .5;
  cursor: not-allowed;
}

.combo-crop-error {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--color-danger-bg, #fef2f2);
  color: var(--color-danger, #dc2626);
  font-size: 13px;
}

.combo-crop-stage :deep(.cropper-view-box) {
  outline-color: var(--color-primary, #2859db);
}

.combo-crop-stage :deep(.cropper-point),
.combo-crop-stage :deep(.cropper-line) {
  background-color: var(--color-primary, #2859db);
}
</style>
