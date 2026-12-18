<script setup>
import { computed, ref, watch } from 'vue'
import { hasPermission } from '@/auth/authorization.js'
import { comboApi } from '@/api/comboOfferApi'
import { errorText, when } from './comboHelpers.js'

const props = defineProps({ offer: Object, balance: Object })
const emit = defineEmits(['adjusted'])
const operation = ref('add')
const quantity = ref('')
const reason = ref('')
const entries = ref([])
const next = ref(null)
const error = ref('')
const busy = ref(false)
const loading = ref(false)
let pendingAdjustment
const allowed = computed(() => hasPermission('combo_offers.update') &&
  hasPermission('inventory.update') && props.offer.status !== 'archived')

async function load(after, signal) {
  loading.value = true
  error.value = ''
  try {
    const response = await comboApi.stockHistory(props.offer.id, after, signal)
    if (signal?.aborted) return
    entries.value = after ? [...entries.value, ...response.data] : response.data
    next.value = response.next_after_id
  } catch (failure) {
    if (!signal?.aborted) error.value = errorText(failure)
  } finally {
    if (!signal?.aborted) loading.value = false
  }
}
watch(() => props.offer.id, (_, previous, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  entries.value = []
  next.value = null
  pendingAdjustment = null
  load(undefined, controller.signal)
}, { immediate: true })

const names = { initial: 'Initial stock', add: 'Added', remove: 'Removed', set: 'Corrected',
  reserve: 'Reserved', release: 'Released', sale: 'Sold', replacement: 'Replacement adjustment' }

async function submit() {
  if (busy.value || !allowed.value) return
  busy.value = true
  error.value = ''
  const input = { operation: operation.value, quantity: Number(quantity.value), reason: reason.value.trim() }
  const fingerprint = JSON.stringify(input)
  if (pendingAdjustment?.fingerprint !== fingerprint) pendingAdjustment = { fingerprint, key: crypto.randomUUID() }
  try {
    const balance = await comboApi.adjustStock(props.offer.id, { ...input, operation_key: pendingAdjustment.key })
    emit('adjusted', balance)
    pendingAdjustment = null
    quantity.value = ''
    reason.value = ''
    await load()
  } catch (failure) {
    error.value = errorText(failure)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="co-panel co-stack" aria-labelledby="combo-stock-title">
    <h2 id="combo-stock-title">Combo Stock</h2>
    <dl class="co-metrics">
      <div><dt>On hand</dt><dd>{{ balance.onHand }}</dd></div>
      <div><dt>Reserved</dt><dd>{{ balance.reserved }}</dd></div>
      <div><dt>Available</dt><dd>{{ balance.available }}</dd></div>
    </dl>
    <form v-if="allowed" class="co-form-grid" @submit.prevent="submit">
      <label class="co-field">Adjustment
        <select v-model="operation" :disabled="busy">
          <option value="add">Add stock</option><option value="remove">Remove stock</option><option value="set">Set stock</option>
        </select>
      </label>
      <label class="co-field">Quantity
        <input v-model="quantity" required type="number" :min="operation === 'set' ? balance.reserved : 1"
          max="4294967295" step="1" :disabled="busy" />
      </label>
      <label class="co-field">Reason
        <input v-model="reason" required maxlength="255" :disabled="busy" />
      </label>
      <div><button type="submit" class="co-btn primary" :disabled="busy">Save adjustment</button></div>
    </form>
    <p v-if="error" class="co-note error" role="alert">{{ error }}</p>
    <h3>Stock history</h3>
    <p v-if="loading" role="status">Loading stock history…</p>
    <p v-else-if="!entries.length && !error" class="co-muted">No stock movements yet.</p>
    <div v-if="entries.length" class="co-table-wrap">
      <table class="co-table co-responsive">
        <thead><tr><th>Movement</th><th>On hand</th><th>Reserved</th><th>Reason</th><th>Recorded</th></tr></thead>
        <tbody><tr v-for="entry in entries" :key="entry.id">
          <td>{{ names[entry.operation] }}</td>
          <td data-label="On hand">{{ entry.previous_on_hand }} → {{ entry.resulting_on_hand }}</td>
          <td data-label="Reserved">{{ entry.previous_reserved }} → {{ entry.resulting_reserved }}</td>
          <td data-label="Reason">{{ entry.reason }}</td>
          <td data-label="Recorded">{{ when(entry.created_at) }}</td>
        </tr></tbody>
      </table>
    </div>
    <button v-if="next" type="button" class="co-btn" :disabled="loading" @click="load(next)">More stock movements</button>
  </section>
</template>
