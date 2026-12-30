<script setup>
import { computed, onMounted, ref } from 'vue'
import api from '@/api/axios'
import { hasPermission } from '@/auth/authorization'

const loading = ref(false)
const saving = ref(false)
const error = ref('')
const message = ref('')
const preview = ref(null)
const search = ref('')
const filter = ref('all')
const page = ref(1)
const pageSize = 20
const selected = ref(null)

const imageEditor = ref(null)
const imageLoading = ref(false)
const imageSaving = ref(false)
const imageError = ref('')
const chosenImage = ref(null)

async function openImageEditor(row) {
  if (!canEdit.value || imageLoading.value || imageSaving.value) return

  imageLoading.value = true
  imageError.value = ''
  imageEditor.value = { row, images: [] }
  chosenImage.value = null

  try {
    const id = String(row.review.variant_id)
    const response = await api.get(`/merchant/variants/${id}/images`)

    imageEditor.value = {
      row,
      ...response.data
    }

    chosenImage.value = response.data.assignedImageId ||
      response.data.suggestedImageId || null
  } catch {
    imageError.value = 'Unable to load the product gallery.'
  } finally {
    imageLoading.value = false
  }
}

async function saveVariantImage(remove = false) {
  if (!canEdit.value || imageSaving.value ||
      imageLoading.value || !imageEditor.value) return

  const imageId = remove ? null : chosenImage.value

  if (!remove && !imageId) return

  if (!window.confirm(remove
    ? 'Remove this verified image assignment?'
    : 'Confirm that this image accurately represents the selected variant?')) return

  imageSaving.value = true
  imageError.value = ''

  try {
    const id = String(imageEditor.value.row.review.variant_id)

    const response = await api.put(
      `/merchant/variants/${id}/image`,
      { imageId, confirmed: true }
    )

    if (response.data?.success !== true) {
      throw new Error('Image assignment not confirmed.')
    }

    imageEditor.value = null
    message.value = 'Variant image assignment saved.'
    await loadPreview()
  } catch {
    imageError.value = 'Unable to save the image assignment.'
  } finally {
    imageSaving.value = false
  }
}

const diagnostics = ref(null)
const diagnosticsLoading = ref(false)
const diagnosticsError = ref('')

const diagnosticsByOffer = computed(() =>
  new Map(
    (diagnostics.value?.products || [])
      .map(row => [row.offerId, row])
  )
)

const diagnosticsLabels = {
  approved: 'Approved',
  pending: 'Pending',
  disapproved: 'Disapproved',
  unknown: 'Unknown'
}

async function loadDiagnostics() {
  if (diagnosticsLoading.value) return

  diagnosticsLoading.value = true
  diagnosticsError.value = ''

  try {
    const response = await api.get('/merchant/diagnostics')
    diagnostics.value = response.data
  } catch {
    diagnosticsError.value =
      'Unable to refresh cached Google diagnostics.'
  } finally {
    diagnosticsLoading.value = false
  }
}

const dimensionKeys = ['color', 'size', 'material', 'pattern']

const form = ref({
  gtin: '',
  mpn: '',
  evidence: '',
  dimensions: {}
})

const canEdit = computed(() =>
  hasPermission('products.update')
)

const rows = computed(() =>
  Array.isArray(preview.value?.offers)
    ? preview.value.offers
    : []
)

const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()

  return rows.value.filter(row => {
    const review = row.review || {}

    if (filter.value === 'eligible' && !row.payload) {
      return false
    }

    if (filter.value === 'excluded' && row.payload) {
      return false
    }

    if (
      filter.value === 'identifiers' &&
      !row.reasons?.some(reason =>
        reason.code === 'UNVERIFIED_IDENTIFIER'
      )
    ) {
      return false
    }

    if (filter.value === 'variant-images' &&
        !row.reasons?.some(reason =>
          reason.code === 'VARIANT_IMAGE_VERIFICATION_REQUIRED'
        )) return false

    const google = diagnosticsByOffer.value.get(row.offerId)

    if (filter.value === 'google-disapproved' &&
        google?.approvalStatus !== 'disapproved') return false

    if (filter.value === 'google-pending' &&
        google?.approvalStatus !== 'pending') return false

    if (filter.value === 'google-approved' &&
        google?.approvalStatus !== 'approved') return false

    if (filter.value === 'google-actionable' &&
        !google?.actionable) return false

    if (filter.value === 'google-warnings' &&
        !google?.hasWarnings) return false

    return !query || [
      row.offerId,
      review.product_name,
      review.variant_name,
      review.sku,
      review.brand,
      review.verified_identifiers?.gtin,
      review.verified_identifiers?.mpn
    ].some(value =>
      String(value || '').toLowerCase().includes(query)
    )
  })
})

const totalPages = computed(() =>
  Math.max(1, Math.ceil(filtered.value.length / pageSize))
)

const visibleRows = computed(() => {
  const current = Math.min(page.value, totalPages.value)
  const start = (current - 1) * pageSize

  return filtered.value.slice(start, start + pageSize)
})

function currency(value) {
  if (value === null || value === undefined ||
      !Number.isFinite(Number(value))) {
    return 'Unavailable'
  }

  return new Intl.NumberFormat('en-LK', {
    style: 'currency',
    currency: 'LKR'
  }).format(Number(value))
}

function reasonLabel(code) {
  return String(code || '')
    .replaceAll('_', ' ')
    .toLowerCase()
}

async function loadPreview() {
  if (loading.value) return

  loading.value = true
  error.value = ''

  try {
    const response = await api.get('/merchant/preview')

    if (
      response.data?.outcome !== 'dry-run' ||
      !Array.isArray(response.data?.offers)
    ) {
      throw new Error('Unexpected Merchant preview response.')
    }

    preview.value = response.data
    page.value = 1
  } catch (err) {
    error.value =
      err.response?.data?.message ||
      err.message ||
      'Unable to load Merchant preview.'
  } finally {
    loading.value = false
  }
}

function openReview(row) {
  if (!canEdit.value || saving.value) return

  selected.value = row
  const review = row.review || {}

  form.value = {
    gtin: review.verified_identifiers?.gtin || '',
    mpn: review.verified_identifiers?.mpn || '',
    evidence: review.verification_evidence || '',
    dimensions: Object.fromEntries(
      dimensionKeys.map(key => [
        key,
        review.verified_dimensions?.[key] || ''
      ])
    )
  }

  error.value = ''
  message.value = ''
}

function closeReview() {
  if (!saving.value) selected.value = null
}

async function saveReview() {
  if (!canEdit.value || saving.value || !selected.value) return

  const variantId = String(
    selected.value.review?.variant_id || ''
  )

  if (!/^[1-9]\d{0,19}$/.test(variantId)) {
    error.value = 'Invalid variant identity.'
    return
  }

  const gtin = form.value.gtin.trim()
  const mpn = form.value.mpn.trim()
  const evidence = form.value.evidence.trim()

  if ((!gtin && !mpn) || !evidence) {
    error.value =
      'Enter a verified GTIN or manufacturer part number and its evidence.'
    return
  }

  if (
    gtin &&
    !/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(gtin)
  ) {
    error.value = 'GTIN must contain 8, 12, 13 or 14 digits.'
    return
  }

  saving.value = true
  error.value = ''
  message.value = ''

  try {
    const response = await api.put(
      `/merchant/variants/${variantId}/review`,
      {
        gtin: gtin || null,
        mpn: mpn || null,
        evidence,
        dimensions: Object.fromEntries(
          Object.entries(form.value.dimensions)
            .map(([key, value]) => [key, value.trim()])
            .filter(([, value]) => value)
        )
      }
    )

    if (response.data?.success !== true) {
      throw new Error('Review was not confirmed.')
    }

    selected.value = null
    message.value =
      'Identifier review saved. No Google submission was performed.'

    await loadPreview()
  } catch (err) {
    error.value =
      err.response?.status === 409
        ? 'This GTIN is already assigned to another variant.'
        : err.response?.data?.message ||
          err.message ||
          'Unable to save identifier review.'
  } finally {
    saving.value = false
  }
}


const identifierQueue = ref([])
const identifierEnabled = ref(false)
const identifierLoading = ref(false)
const identifierSaving = ref(false)
const identifierError = ref('')
const identifierMessage = ref('')
const identifierSelections = ref({})
const specificationSelections = ref({})
const identifierApprovedCount = ref(0)

const selectedIdentifiers = computed(() =>
  identifierQueue.value.filter(row =>
    identifierSelections.value[String(row.variantId)] === true &&
    (
      !needsSpecificationReview(row) ||
      specificationSelections.value[String(row.variantId)] === true
    )
  )
)

async function loadIdentifierQueue() {
  if (!canEdit.value || identifierLoading.value ||
      identifierSaving.value) return

  identifierLoading.value = true
  identifierError.value = ''
  identifierSelections.value = {}
  specificationSelections.value = {}

  try {
    const response = await api.get(
      '/merchant/identifiers/queue'
    )

    identifierEnabled.value =
      response.data?.enabled === true

    identifierQueue.value =
      identifierEnabled.value &&
      Array.isArray(response.data?.candidates)
        ? response.data.candidates
        : []
  } catch (err) {
    identifierQueue.value = []
    identifierEnabled.value = false

    identifierError.value =
      err.response?.data?.message ||
      'Unable to load manufacturer evidence.'
  } finally {
    identifierLoading.value = false
  }
}

function specificationWarning(row) {
  const warnings = {
    '53': 'Verify the charger wattage against the actual product.',
    '146': 'Verify the waterproof claim against manufacturer specifications.',
    '147': 'Verify Bluetooth version and battery capacity.',
    '149': 'Verify the supplied charging cable and package contents.',
    '150': 'Verify the exact cable connectors.',
    '151': 'Verify the exact cable connectors.'
  }

  return warnings[String(row.variantId)] ||
    'Verify the exact product specifications and package contents.'
}

function needsSpecificationReview(row) {
  return row.requiresSpecificationCheck ||
    ['53', '146', '147', '149', '150', '151']
      .includes(String(row.variantId))
}

async function approveIdentifiers() {
  if (!canEdit.value ||
      !identifierEnabled.value ||
      identifierSaving.value ||
      identifierLoading.value) return

  const selectedRows = selectedIdentifiers.value

  if (!selectedRows.length || selectedRows.length > 50) {
    identifierError.value =
      'Select between 1 and 50 verified identifiers.'
    return
  }

  if (selectedRows.some(row =>
    needsSpecificationReview(row) &&
    specificationSelections.value[String(row.variantId)] !== true
  )) {
    identifierError.value =
      'Complete all required specification checks.'
    return
  }

  const confirmed = window.confirm(
    `Approve ${selectedRows.length} manufacturer identifiers? ` +
    'Confirm that each manufacturer model matches the exact product. ' +
    'Eligible products may be submitted by the scheduled Merchant worker.'
  )

  if (!confirmed) return

  identifierSaving.value = true
  identifierError.value = ''
  identifierMessage.value = ''

  let refresh = false

  try {
    const response = await api.post(
      '/merchant/identifiers/approve',
      {
        selections: selectedRows.map(row => ({
          variantId: String(row.variantId),
          evidenceFingerprint: row.evidenceFingerprint,
          confirmed: true,
          specificationsConfirmed:
            specificationSelections.value[
              String(row.variantId)
            ] === true
        }))
      }
    )

    if (response.data?.success !== true ||
        response.data?.count !== selectedRows.length) {
      throw new Error(
        'Approval result could not be confirmed. Refresh the queue.'
      )
    }

    identifierApprovedCount.value += response.data.count

    identifierMessage.value =
      `${response.data.count} identifiers approved. ` +
      'No immediate Google submission was performed.'

    refresh = true
  } catch (err) {
    const rejected = err.response?.data?.rejected

    identifierError.value =
      err.response?.data?.message ||
      err.message ||
      'Approval could not be confirmed.'

    if (Array.isArray(rejected) && rejected.length) {
      identifierError.value += ' ' + rejected.map(row =>
        `Variant ${row.variantId}: ${reasonLabel(row.reason)}`
      ).join('; ')
    }

    refresh = true
  } finally {
    identifierSaving.value = false
  }

  if (refresh) {
    await loadIdentifierQueue()
    await loadPreview()
  }
}

onMounted(() => {
  if (canEdit.value) loadIdentifierQueue()
})


onMounted(loadPreview)
onMounted(loadDiagnostics)
</script>

<template>
  <section class="merchant-page">
    <header class="page-header">
      <div>
        <h1>Merchant Center</h1>
        <p>Manage Google product listings, catalogue eligibility and synchronization.</p>
      </div>

      <button
        type="button"
        :disabled="loading || saving"
        class="primary-button"
        @click="loadPreview"
      >
        {{ loading ? 'Refreshing...' : 'Refresh preview' }}
      </button>
    </header>

    <div class="notice">
      Preview and identifier review only.
      This page does not submit or delete Google Merchant products.
    </div>

    <p v-if="error" class="error" role="alert">
      {{ error }}
    </p>

    <p v-if="message" class="success" role="status">
      {{ message }}
    </p>


    <section class="identifier-panel">
      <header class="identifier-header">
        <div>
          <h2>Google Free Listings Diagnostics</h2>
          <p>Sri Lanka · Google-reported approval status</p>
        </div>

        <button
          type="button"
          :disabled="diagnosticsLoading"
          @click="loadDiagnostics"
        >
          {{ diagnosticsLoading ? 'Loading...' : 'Refresh status' }}
        </button>
      </header>

      <p v-if="diagnosticsError" class="error" role="alert">
        {{ diagnosticsError }}
      </p>

      <template v-if="diagnostics?.available">
        <p class="muted">
          Last checked:
          {{ new Date(diagnostics.checkedAt).toLocaleString() }}
        </p>

        <p v-if="diagnostics.stale" class="withheld">
          Cached results are overdue for refresh.
        </p>

        <div class="identifier-stats">
          <div v-for="key in [
            'total', 'approved', 'pending', 'disapproved',
            'unknown', 'warnings', 'actionable'
          ]" :key="key">
            <span>{{ reasonLabel(key) }}</span>
            <strong>{{ diagnostics.summary[key] }}</strong>
          </div>
        </div>

        <p class="muted">
          Warnings and action-required counts can overlap approval
          statuses. Pending image processing is not necessarily a
          product disapproval.
        </p>
      </template>

      <p v-else>
        {{ diagnosticsLoading
          ? 'Loading Google diagnostics...'
          : 'No Google diagnostics snapshot available yet.' }}
      </p>
    </section>

    <div class="stats">
      <article>
        <span>Total variants</span>
        <strong>{{ preview?.variants ?? '...' }}</strong>
      </article>

      <article>
        <span>Eligible</span>
        <strong>{{ preview?.eligible ?? '...' }}</strong>
      </article>

      <article>
        <span>Withheld</span>
        <strong>{{ preview?.excluded ?? '...' }}</strong>
      </article>

      <article>
        <span>Manual review</span>
        <strong>{{ preview?.manualReview ?? '...' }}</strong>
      </article>
    </div>

    <section
      v-if="preview?.reconciliation?.reviewRequired"
      class="notice"
    >
      <strong>Previously submitted offers requiring review</strong>

      <p>
        {{ preview.reconciliation.reviewRequired }}
        offer(s) require manual reconciliation.
      </p>

      <ul>
        <li
          v-for="offer in preview.reconciliation.offers"
          :key="offer.offerId"
        >
          {{ offer.offerId }}: {{ reasonLabel(offer.reason) }}
        </li>
      </ul>
    </section>

    <div class="filters">
      <input
        v-model="search"
        aria-label="Search Merchant catalog"
        placeholder="Search product, SKU, brand or GTIN"
        @input="page = 1"
      />

      <select
        v-model="filter"
        aria-label="Filter Merchant eligibility"
        @change="page = 1"
      >
        <option value="all">All variants</option>
        <option value="eligible">Eligible</option>
        <option value="excluded">Withheld</option>
        <option value="identifiers">Missing identifiers</option>
        <option value="variant-images">Variant images required</option>
        <option value="google-approved">Google approved</option>
        <option value="google-pending">Google pending</option>
        <option value="google-disapproved">Google disapproved</option>
        <option value="google-actionable">Google action required</option>
        <option value="google-warnings">Google warnings</option>
      </select>
    </div>

    <p v-if="loading" role="status">Loading catalog preview...</p>

    <div v-if="preview" class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Product / SKU</th>
            <th>COD price</th>
            <th>Stock</th>
            <th>Identifiers</th>
            <th>Eligibility</th>
            <th>Google status</th>
            <th>Action</th>
          </tr>
        </thead>

        <tbody>
          <tr v-for="row in visibleRows" :key="row.offerId">
            <td>
              <strong>{{ row.review?.product_name }}</strong>
              <small>{{ row.review?.variant_name }}</small>
              <small>{{ row.review?.sku || row.offerId }}</small>
            </td>

            <td>{{ currency(row.review?.cod_price) }}</td>
            <td>{{ row.review?.available_quantity ?? 'Unknown' }}</td>

            <td>
              <small>
                GTIN: {{ row.review?.verified_identifiers?.gtin || 'Not verified' }}
              </small>
              <small>
                MPN: {{ row.review?.verified_identifiers?.mpn || 'Not verified' }}
              </small>
            </td>

            <td>
              <span :class="row.payload ? 'success' : 'withheld'">
                {{ row.payload ? 'Eligible' : 'Withheld' }}
              </span>

              <small
                v-for="reason in row.reasons"
                :key="reason.code"
              >
                {{ reasonLabel(reason.code) }}
              </small>
            </td>

            <td>
              <template v-if="diagnosticsByOffer.has(row.offerId)">
                <strong :class="{
                  success: diagnosticsByOffer.get(row.offerId).approvalStatus === 'approved',
                  withheld: diagnosticsByOffer.get(row.offerId).approvalStatus === 'pending',
                  error: diagnosticsByOffer.get(row.offerId).approvalStatus === 'disapproved'
                }">
                  {{ diagnosticsLabels[
                    diagnosticsByOffer.get(row.offerId).approvalStatus
                  ] || 'Unknown' }}
                </strong>

                <small
                  v-for="(issue, index) in diagnosticsByOffer.get(row.offerId).issues"
                  :key="index"
                >
                  {{ issue.description || reasonLabel(issue.code) }}
                  <span v-if="issue.resolution === 'pending_processing'">
                    (Processing)
                  </span>
                </small>
              </template>

              <span v-else class="muted">Not reported</span>
            </td>

            <td>
              <button
                v-if="canEdit"
                type="button"
                :disabled="saving || loading"
                @click="openReview(row)"
              >
                Review
              </button>

              <button
                v-if="canEdit"
                type="button"
                :disabled="imageLoading || imageSaving"
                @click="openImageEditor(row)"
              >
                {{ row.review?.verified_image_id
                  ? 'Change image' : 'Assign image' }}
              </button>

              <span v-else>Read only</span>
            </td>
          </tr>

          <tr v-if="!visibleRows.length">
            <td colspan="7">No matching variants.</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="preview" class="pagination">
      <span>{{ filtered.length }} variants</span>

      <button
        type="button"
        :disabled="page <= 1"
        @click="page--"
      >
        Previous
      </button>

      <span>{{ Math.min(page, totalPages) }} / {{ totalPages }}</span>

      <button
        type="button"
        :disabled="page >= totalPages"
        @click="page++"
      >
        Next
      </button>
    </div>

    <section
      v-if="canEdit"
      class="identifier-panel"
    >
      <header class="identifier-header">
        <div>
          <h2>Manufacturer Identifier Verification</h2>
          <p>
            Compare manufacturer evidence with the exact
            South West product before approving an identifier.
          </p>
        </div>

        <button
          type="button"
          :disabled="identifierLoading || identifierSaving"
          @click="loadIdentifierQueue"
        >
          {{ identifierLoading ? 'Loading...' : 'Refresh evidence' }}
        </button>
      </header>

      <p
        v-if="identifierError"
        class="error"
        role="alert"
      >
        {{ identifierError }}
      </p>

      <p
        v-if="identifierMessage"
        class="success"
        role="status"
      >
        {{ identifierMessage }}
      </p>

      <p v-if="identifierLoading">
        Loading manufacturer evidence...
      </p>

      <p v-else-if="!identifierEnabled">
        Manufacturer bulk approval is currently unavailable
        or disabled.
      </p>

      <template v-else>
        <div class="identifier-stats">
          <div>
            <span>Pending candidates</span>
            <strong>{{ identifierQueue.length }}</strong>
          </div>

          <div>
            <span>Ready to approve</span>
            <strong>{{ selectedIdentifiers.length }}</strong>
          </div>

          <div>
            <span>Approved this session</span>
            <strong>{{ identifierApprovedCount }}</strong>
          </div>
        </div>

        <p v-if="!identifierQueue.length">
          No pending manufacturer evidence candidates.
        </p>

        <div
          v-if="identifierQueue.length"
          class="identifier-table-wrapper"
        >
          <table class="identifier-table">
            <thead>
              <tr>
                <th scope="col">South West product</th>
                <th scope="col">Manufacturer evidence</th>
                <th scope="col">Confirmation</th>
              </tr>
            </thead>

            <tbody>
              <tr
                v-for="row in identifierQueue"
                :key="row.variantId"
              >
                <td>
                  <strong>{{ row.productName }}</strong>
                  <small>{{ row.variantName }}</small>
                  <small>{{ row.brand }}</small>
                  <small>Variant #{{ row.variantId }}</small>
                </td>

                <td>
                  <strong>{{ row.manufacturerProductName }}</strong>
                  <small>
                    Proposed MPN: {{ row.proposedMpn }}
                  </small>
                  <small>
                    Collected: {{ String(row.checkedAt || '').slice(0, 10) }}
                  </small>

                  <a
                    v-if="String(row.sourceUrl || '').startsWith('https://')"
                    :href="row.sourceUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View manufacturer source
                  </a>

                  <p
                    v-if="needsSpecificationReview(row)"
                    class="identifier-warning"
                  >
                    {{ specificationWarning(row) }}
                  </p>
                </td>

                <td>
                  <label class="identifier-check">
                    <input
                      v-model="identifierSelections[String(row.variantId)]"
                      type="checkbox"
                      :disabled="identifierSaving || identifierLoading"
                    />
                    Exact manufacturer model confirmed
                  </label>

                  <label
                    v-if="needsSpecificationReview(row)"
                    class="identifier-check"
                  >
                    <input
                      v-model="specificationSelections[String(row.variantId)]"
                      type="checkbox"
                      :disabled="identifierSaving || identifierLoading"
                    />
                    Specifications and package confirmed
                  </label>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <footer class="identifier-actions">
          <p>
            Approve only identifiers that match the exact
            product. Existing reviews will not be overwritten.
          </p>

          <button
            type="button"
            :disabled="
              identifierSaving ||
              identifierLoading ||
              !selectedIdentifiers.length ||
              selectedIdentifiers.length > 50
            "
            @click="approveIdentifiers"
          >
            {{
              identifierSaving
                ? 'Approving...'
                : `Approve selected (${selectedIdentifiers.length})`
            }}
          </button>
        </footer>
      </template>
    </section>

    <div
      v-if="imageEditor"
      class="image-editor-overlay"
      @click.self="!imageSaving && !imageLoading && (imageEditor = null)"
    >
      <section class="review-panel image-editor"
        role="dialog" aria-modal="true"
        aria-label="Assign variant image">
        <header class="identifier-header">
          <div>
            <h2>Assign variant image</h2>
            <p>{{ imageEditor.row.review?.product_name }}</p>
            <strong>{{ imageEditor.row.review?.variant_name }}</strong>
          </div>

          <button type="button"
            :disabled="imageSaving || imageLoading"
            @click="imageEditor = null">
            Close
          </button>
        </header>

        <p v-if="imageError" class="error" role="alert">
          {{ imageError }}
        </p>

        <p v-if="imageLoading">Loading product gallery...</p>

        <template v-else>
          <p>Select the existing image that matches this exact variant.</p>

          <p v-if="!imageEditor.images.length">
            No valid gallery images available.
          </p>

          <div class="variant-image-grid">
            <button
              v-for="image in imageEditor.images"
              :key="image.id"
              type="button"
              class="variant-image-option"
              :class="{ 'image-selected': chosenImage === image.id }"
              :aria-pressed="chosenImage === image.id"
              :disabled="imageSaving"
              @click="chosenImage = image.id"
            >
              <img :src="image.url"
                :alt="image.altText || 'Product gallery image'"
                loading="lazy" />

              <span>{{ image.altText || `Image #${image.id}` }}</span>

              <small v-if="image.id === imageEditor.suggestedImageId">
                Suggested match
              </small>

              <small v-if="image.id === imageEditor.assignedImageId">
                Currently verified
              </small>
            </button>
          </div>

          <div class="actions">
            <button
              v-if="imageEditor.assignedImageId"
              type="button"
              :disabled="imageSaving"
              @click="saveVariantImage(true)">
              Remove assignment
            </button>

            <button
              type="button"
              class="primary-button"
              :disabled="!chosenImage || imageSaving"
              @click="saveVariantImage()">
              {{ imageSaving ? 'Saving...' : 'Confirm image' }}
            </button>
          </div>
        </template>
      </section>
    </div>

    <section v-if="selected" class="review-panel">
      <h2>Review manufacturer identifiers</h2>
      <p>{{ selected.review?.product_name }}</p>
      <p>{{ selected.review?.sku }}</p>

      <form @submit.prevent="saveReview">
        <label>
          GTIN / Manufacturer barcode
          <input
            v-model="form.gtin"
            type="text"
            inputmode="numeric"
            maxlength="14"
            :disabled="saving"
          />
        </label>

        <label>
          Manufacturer part number
          <input
            v-model="form.mpn"
            maxlength="70"
            :disabled="saving"
          />
        </label>

        <label>
          Verification evidence
          <textarea
            v-model="form.evidence"
            maxlength="500"
            required
            :disabled="saving"
          />
        </label>

        <p class="muted">
          Use manufacturer packaging, documentation or verified
          supplier records. Do not invent identifiers from internal SKUs.
        </p>

        <h3>Verified variant dimensions</h3>

        <div class="dimensions">
          <label v-for="key in dimensionKeys" :key="key">
            {{ key }}

            <input
              v-model="form.dimensions[key]"
              maxlength="100"
              :disabled="saving"
            />
          </label>
        </div>

        <div class="actions">
          <button
            type="button"
            :disabled="saving"
            @click="closeReview"
          >
            Cancel
          </button>

          <button
            type="submit"
            :disabled="saving || loading"
          >
            {{ saving ? 'Saving...' : 'Save verification' }}
          </button>
        </div>
      </form>
    </section>
  </section>
</template>


<style scoped>
.merchant-page {
  width: 100%;
  min-width: 0;
  display: grid;
  gap: var(--spacing-lg);
  font-family: var(--font-family);
  color: var(--color-text-primary);
}

.page-header,
.filters,
.pagination,
.actions,
.identifier-header,
.identifier-actions {
  display: flex;
  align-items: center;
  gap: var(--spacing-lg);
  flex-wrap: wrap;
}

.page-header,
.identifier-header,
.identifier-actions {
  justify-content: space-between;
}

.page-header {
  margin-bottom: var(--spacing-lg);
}

.page-header h1 {
  margin: 0;
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}

h2 {
  margin: 0 0 6px;
  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-semibold);
}

h3 {
  font-size: var(--font-size-md);
}

p {
  margin: 5px 0;
  font-size: var(--font-size-md);
  color: var(--color-text-secondary);
}

.stats,
.identifier-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: var(--spacing-lg);
}

.stats article,
.identifier-stats > div,
.identifier-panel,
.review-panel,
.notice,
.filters,
.table-wrap {
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
}

.stats article,
.identifier-stats > div {
  padding: var(--spacing-lg);
}

.stats span,
.identifier-stats span {
  display: block;
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
  text-transform: capitalize;
}

.stats strong,
.identifier-stats strong {
  display: block;
  margin-top: 8px;
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}

.identifier-panel,
.review-panel,
.notice,
.filters {
  padding: var(--spacing-xl);
}

.identifier-stats {
  margin: var(--spacing-lg) 0;
}

.table-wrap,
.identifier-table-wrapper {
  overflow-x: auto;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-sm);
}

.table-wrap table {
  min-width: 920px;
}

.identifier-table {
  min-width: 720px;
}

th {
  background: var(--color-hover-bg);
  color: var(--color-text-secondary);
  text-transform: uppercase;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  letter-spacing: .025em;
}

th,
td {
  padding: 14px var(--spacing-lg);
  text-align: left;
  vertical-align: middle;
  border-bottom: 1px solid var(--color-border-light);
}

td {
  color: var(--color-text-secondary);
}

td strong {
  color: var(--color-text-primary);
  font-weight: var(--font-weight-semibold);
}

tbody tr:hover {
  background: var(--color-hover-bg);
}

tbody tr:last-child td {
  border-bottom: 0;
}

small {
  display: block;
  margin-top: 5px;
  color: var(--color-text-secondary);
  line-height: 1.5;
}

button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px var(--spacing-md);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  cursor: pointer;
  transition: background var(--transition-fast);
}

button:hover {
  background: var(--color-hover-bg);
  color: var(--color-text-primary);
}

button.primary-button,
button[type="submit"] {
  padding: 10px var(--spacing-lg);
  border-color: var(--color-primary);
  border-radius: var(--radius-lg);
  background: var(--color-primary);
  color: var(--color-text-light);
}

button.primary-button:hover,
button[type="submit"]:hover {
  background: var(--color-primary-hover);
}

button:disabled {
  opacity: .5;
  cursor: not-allowed;
}

input:not([type="checkbox"]),
select,
textarea {
  box-sizing: border-box;
  min-height: 40px;
  padding: 8px var(--spacing-md);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-md);
  outline: none;
}

input::placeholder {
  color: var(--color-text-muted);
}

input:focus,
select:focus,
textarea:focus {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 3px var(--color-primary-light);
}

.filters input {
  flex: 1;
  min-width: 200px;
}

.filters select {
  min-width: 190px;
}

.pagination {
  justify-content: flex-end;
  padding: var(--spacing-md);
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.pagination > span:first-child {
  margin-right: auto;
}

label {
  display: grid;
  gap: 6px;
  margin: var(--spacing-md) 0;
  font-size: var(--font-size-sm);
}

textarea {
  min-height: 100px;
  resize: vertical;
}

.dimensions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: var(--spacing-lg);
}

.success {
  color: #15803d;
}

.withheld,
.identifier-warning {
  color: #b45309;
}

.error {
  color: var(--color-danger);
}

td .success,
td .withheld,
td .error {
  display: inline-flex;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

td .success {
  background: #ecfdf3;
  color: #15803d;
}

td .withheld {
  background: #fffbeb;
  color: #b45309;
}

td .error {
  background: var(--color-danger-bg);
}

.muted {
  font-size: var(--font-size-sm);
  color: var(--color-text-secondary);
}

.identifier-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
}

.identifier-check input {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  accent-color: var(--color-primary);
}

.identifier-table a {
  display: inline-block;
  margin-top: 8px;
  color: var(--color-primary);
  text-decoration: underline;
}

.identifier-actions {
  margin-top: var(--spacing-lg);
}

@media (max-width: 768px) {
  .page-header,
  .filters,
  .identifier-header {
    align-items: stretch;
    flex-direction: column;
  }

  .filters input,
  .filters select {
    width: 100%;
    min-width: 0;
  }

  .stats,
  .identifier-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .pagination {
    justify-content: center;
  }
}

.image-editor-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(0, 0, 0, .45);
}

.image-editor {
  width: min(900px, 100%);
  max-height: 85vh;
  overflow-y: auto;
  box-sizing: border-box;
}

.variant-image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: var(--spacing-lg);
  margin: var(--spacing-lg) 0;
}

button.variant-image-option {
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 8px;
  padding: 10px;
  overflow-wrap: anywhere;
  text-align: center;
}

.variant-image-option img {
  width: 100%;
  aspect-ratio: 1;
  object-fit: contain;
  border-radius: var(--radius-md);
  background: var(--color-hover-bg);
}

button.variant-image-option.image-selected {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 2px var(--color-primary-light);
}

.image-editor .actions {
  justify-content: flex-end;
}
</style>
