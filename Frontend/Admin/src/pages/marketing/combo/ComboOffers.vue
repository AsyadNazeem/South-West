<script setup>
import { computed, ref, watch } from 'vue'
import {
  Plus, RefreshCw, Eye, Pencil,
  ClipboardCheck, Copy, Archive
} from 'lucide-vue-next'
import AppPagination from '@/components/common/AppPagination.vue'
import { hasPermission } from '@/auth/authorization.js'
import { comboApi } from '@/api/comboOfferApi'
import ComboPreview from './ComboPreview.vue'
import { detailPath, editPath, errorText, listPath, money, selectionsFor, when } from './comboHelpers.js'
import './comboAdmin.css'

const rows = ref([])
const search = ref('')
const status = ref('')
const page = ref(1)
const pageSize = ref(10)
const pagination = ref({})
const loading = ref(true)
const generation = ref(0)
const busy = ref(false)
const error = ref('')
const actionError = ref('')
const canReadInventory = computed(() => hasPermission('inventory.view'))
const can = action => hasPermission('combo_offers.' + action)

watch([search, status, pageSize], () => { page.value = 1 })
watch([search, status, page, pageSize, generation], ([query, filter, current, limit], _, cleanup) => {
  const controller = new AbortController()
  loading.value = true
  error.value = ''
  rows.value = []
  const timer = setTimeout(async () => {
    const signal = controller.signal
    try {
      const response = await comboApi.list({ search: query.trim(), status: filter || undefined, page: current, pageSize: limit }, signal)
      if (signal.aborted) return
      pagination.value = response.pagination
      rows.value = response.data
      // The list endpoint is paged. Enrich a few rows at a time using saved
      // configurations so concurrent requests stay bounded.
      for (let index = 0; index < response.data.length && !signal.aborted; index += 4) {
        const enriched = await Promise.all(response.data.slice(index, index + 4).map(async row => {
          try {
            const offer = await comboApi.detail(row.id, signal)
            const selection = selectionsFor(offer.components)
            const complete = selection.length >= 2 && selection.length === offer.components.length
            const preview = complete && offer.base_price ? comboApi.price(row.id, selection, signal) : null
            const inventory = canReadInventory.value
              ? comboApi.inventory(row.id, complete ? selection.map(entry => entry.variant_id) : [], signal) : null
            const [price, stock] = await Promise.allSettled([preview, inventory])
            return { ...row, ...offer, offer,
              price: price.status === 'fulfilled' && price.value?.revision === offer.revision ? price.value : null,
              stock: stock.status === 'fulfilled' && stock.value?.revision === offer.revision ? stock.value : null }
          } catch {
            return row
          }
        }))
        if (!signal.aborted) rows.value.splice(index, enriched.length, ...enriched)
      }
    } catch (failure) {
      if (!signal.aborted) error.value = errorText(failure)
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }, 240)
  cleanup(() => { clearTimeout(timer); controller.abort() })
}, { immediate: true })

async function act(row, action) {
  if (busy.value) return
  if (action === 'archive' && !window.confirm(`Archive “${row.name}”? The offer will remain in the history.`)) return
  busy.value = true
  actionError.value = ''
  try {
    await comboApi[action](row.id, row.offer?.revision ?? row.revision)
    generation.value++
  } catch (failure) {
    actionError.value = errorText(failure)
  } finally {
    busy.value = false
  }
}

function range(row) {
  const price = row.price
  if (!price) return '—'
  return price.minimum === price.maximum ? money(price.minimum) : `${money(price.minimum)} – ${money(price.maximum)}`
}
</script>

<template>
  <main class="combo-admin">
    <header class="co-header">
      <div><h1>Combo Offers</h1><p class="co-muted">Create and manage product bundles, pricing and availability.</p></div>
      <div class="co-actions">
        <button type="button" class="co-btn" :disabled="busy" @click="generation++"><RefreshCw :size="15" /> Refresh</button>
        <RouterLink v-if="can('create')" :to="listPath + '/create'" class="co-btn primary"><Plus :size="17" /> Create Combo</RouterLink>
      </div>
    </header>
    <section class="co-panel co-stack" aria-label="Combo Offers list">
      <div class="co-toolbar co-list-tools">
        <label class="co-field">Search combos<input v-model="search" type="search" maxlength="100" placeholder="Name or SKU"></label>
        <label class="co-field">Status<select v-model="status" aria-label="Status">
          <option value="">All statuses</option>
          <option v-for="value in ['draft', 'active', 'inactive', 'archived']" :key="value" :value="value">{{ value[0].toUpperCase() + value.slice(1) }}</option>
        </select></label>
      </div>
      <p v-if="error || actionError" class="co-note error" role="alert">{{ error || actionError }}</p>
      <p v-if="loading" role="status" class="co-muted">Loading Combo Offers…</p>
      <p v-if="!loading && !error && !rows.length" class="co-empty">No Combo Offers match this view.</p>
      <div v-if="rows.length" class="co-table-wrap">
        <table class="co-table co-responsive co-offer-table">
          <colgroup><col class="co-col-offer"><col class="co-col-count"><col class="co-col-base"><col class="co-col-range">
            <col class="co-col-savings"><col class="co-col-complete"><col class="co-col-status"><col class="co-col-date"><col class="co-col-actions">
          </colgroup>
          <thead><tr><th>Offer</th><th>Products</th><th>Base price</th><th>Configured price</th><th>Sample savings</th><th>Complete combos</th><th>Status</th><th>Last updated</th><th>Actions</th></tr></thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id">
              <td data-label="Offer"><div class="co-offer-cell"><ComboPreview :preview="row.offer?.images.find(image => image.is_cover)?.preview" /><div><RouterLink class="co-product-name" :to="detailPath(row.id)">{{ row.name }}</RouterLink><p class="co-muted">{{ row.sku }}</p></div></div></td>
              <td data-label="Products">{{ row.offer?.components.length ?? '—' }}</td>
              <td data-label="Base price">{{ money(row.base_price) }}</td>
              <td data-label="Configured price">{{ range(row) }}</td>
              <td data-label="Sample savings">{{ money(row.price?.savings) }}</td>
              <td data-label="Complete combos">{{ row.stock?.available_complete_combo_quantity ?? '—' }}</td>
              <td data-label="Status"><span class="co-status" :data-status="row.status">{{ row.status }}</span></td>
              <td data-label="Last updated">{{ when(row.updated_at) }}</td>
              <td data-label="Actions">
                <div class="co-icon-actions">
                  <RouterLink
                    :to="detailPath(row.id)"
                    class="co-icon-btn"
                    title="View"
                    aria-label="View combo offer"
                  >
                    <Eye :size="14" />
                    <span>View</span>
                  </RouterLink>

                  <RouterLink
                    v-if="can('update') && ['draft', 'inactive', 'active'].includes(row.status)"
                    :to="editPath(row.id)"
                    class="co-icon-btn"
                    title="Edit"
                    aria-label="Edit combo offer"
                  >
                    <Pencil :size="14" />
                    <span>Edit</span>
                  </RouterLink>

                  <RouterLink
                    :to="{ path: detailPath(row.id), query: { section: 'review' } }"
                    class="co-icon-btn"
                    title="Publication readiness"
                    aria-label="Publication readiness"
                  >
                    <ClipboardCheck :size="14" />
                    <span>Readiness</span>
                  </RouterLink>

                  <button
                    v-if="can('create')"
                    type="button"
                    class="co-icon-btn"
                    title="Duplicate"
                    aria-label="Duplicate combo offer"
                    :disabled="busy"
                    @click="act(row, 'duplicate')"
                  >
                    <Copy :size="14" />
                    <span>Duplicate</span>
                  </button>

                  <button
                    v-if="can('archive') && row.status !== 'archived'"
                    type="button"
                    class="co-icon-btn danger"
                    title="Archive"
                    aria-label="Archive combo offer"
                    :disabled="busy"
                    @click="act(row, 'archive')"
                  >
                    <Archive :size="14" />
                    <span>Archive</span>
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <AppPagination v-if="rows.length || pagination.total" v-model:page="page" v-model:page-size="pageSize"
        :page-size-options="[5, 10, 20]" :total="pagination.total ?? 0" :total-pages="pagination.totalPages" :loading="loading" />
    </section>
  </main>
</template>
