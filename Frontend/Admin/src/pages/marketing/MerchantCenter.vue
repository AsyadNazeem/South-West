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

onMounted(loadPreview)
</script>

<template>
  <section class="merchant-page">
    <header class="page-header">
      <div>
        <h1>Merchant Center</h1>
        <p>Review product identifiers and Google offer eligibility.</p>
      </div>

      <button
        type="button"
        :disabled="loading || saving"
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
              <button
                v-if="canEdit"
                type="button"
                :disabled="saving || loading"
                @click="openReview(row)"
              >
                Review
              </button>

              <span v-else>Read only</span>
            </td>
          </tr>

          <tr v-if="!visibleRows.length">
            <td colspan="6">No matching variants.</td>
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
  padding: 24px;
  display: grid;
  gap: 20px;
  color: inherit;
}
.page-header,
.filters,
.pagination,
.actions {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}
.page-header {
  justify-content: space-between;
}
h1 {
  font-size: 24px;
  margin: 0 0 6px;
}
h2 {
  font-size: 19px;
}
p {
  margin: 6px 0;
}
.stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 12px;
}
.stats article,
.review-panel {
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  padding: 18px;
}
.stats strong {
  display: block;
  margin-top: 8px;
  font-size: 26px;
}
.notice {
  padding: 14px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
}
.table-wrap {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
th, td {
  padding: 12px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid #cbd5e1;
}
small {
  display: block;
  margin: 5px 0;
  opacity: .8;
}
button,
input,
textarea,
select {
  font: inherit;
  border: 1px solid #94a3b8;
  border-radius: 6px;
  padding: 9px 12px;
  background: transparent;
  color: inherit;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: .5;
  cursor: not-allowed;
}
.filters input {
  flex: 1;
  min-width: 180px;
}
label {
  display: grid;
  gap: 6px;
  margin: 12px 0;
}
textarea {
  min-height: 90px;
  resize: vertical;
}
.dimensions {
  display: grid;
  grid-template-columns: repeat(auto-fit,minmax(150px,1fr));
  gap: 12px;
}
.error {
  color: #dc2626;
}
.success {
  color: #15803d;
}
.withheld {
  color: #b45309;
}
.muted {
  opacity: .75;
  font-size: 13px;
}
</style>
