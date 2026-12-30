<script setup>
import { computed, ref, watch } from 'vue'
import { hasPermission } from '@/auth/authorization.js'
import IndependentComboStock from './IndependentComboStock.vue'
import { comboApi } from '@/api/comboOfferApi'
import { eligible, errorText, money, same, savingsPercent, selectionsFor, when } from './comboHelpers.js'

const props = defineProps({ offer: Object, dirty: Boolean, visible: Boolean })
const emit = defineEmits(['publish'])
const chosen = ref({})
const pricing = ref(null)
const inventory = ref(null)
const readiness = ref(null)
const errors = ref({})
const loading = ref(false)
const events = ref([])
const historyError = ref('')
const historyLoading = ref(false)
const nextEvent = ref(null)
const allocationId = ref('')
const historyCursor = ref('')
const selections = computed(() => selectionsFor(props.offer?.components || [], chosen.value))
const complete = computed(() => selections.value.length >= 2 && selections.value.length === props.offer?.components.length)
const canInventory = computed(() => hasPermission('inventory.view'))
const canAllocate = computed(() => hasPermission('combo_offers.allocate_stock') && hasPermission('inventory.update'))
const showPublish = computed(() => hasPermission('combo_offers.publish') && props.offer?.status !== 'archived')
const rangeKey = computed(() => JSON.stringify(selections.value))

const checks = [
  ['Offer information', ['OFFER_ARCHIVED', 'COMPONENT_ORDER_REQUIRED']],
  ['Two to five distinct products', ['COMPONENT_COUNT']],
  ['Active catalogue products and eligible variants', ['PRODUCT_INACTIVE_OR_MISSING', 'ELIGIBLE_VARIANT_REQUIRED', 'INELIGIBLE_ENABLED_VARIANT', 'VARIANT_REFERENCE_PRICE_REQUIRED']],
  ['Valid LKR base and configured price range', ['BASE_PRICE_REQUIRED', 'PRICE_RANGE_EXCEEDED']],
  ['Valid cover image', ['VALID_COVER_REQUIRED']],
  ['Verified shipping information', ['VERIFIED_SHIPPING_WEIGHT_REQUIRED']]
]
const issues = {
  OFFER_ARCHIVED: 'This offer is archived.',
  COMPONENT_ORDER_REQUIRED: 'Save the component order.',
  COMPONENT_COUNT: 'Select between two and five distinct products.',
  PRODUCT_INACTIVE_OR_MISSING: 'A component is inactive or missing.',
  ELIGIBLE_VARIANT_REQUIRED: 'Enable an active variant for this component.',
  INELIGIBLE_ENABLED_VARIANT: 'An enabled variant is no longer eligible.',
  VARIANT_REFERENCE_PRICE_REQUIRED: 'An enabled variant lacks a current reference price.',
  BASE_PRICE_REQUIRED: 'Enter a positive LKR base price.',
  PRICE_RANGE_EXCEEDED: 'The configured price exceeds the supported LKR amount.',
  VALID_COVER_REQUIRED: 'Upload a valid cover image.',
  VERIFIED_SHIPPING_WEIGHT_REQUIRED: 'Verify the product shipping weight in the catalogue.'
}

function itemName(id) {
  return props.offer?.components.find(component => same(component.id, id))?.item?.item_name || ''
}

function variantName(variantId) {
  for (const component of props.offer?.components || []) {
    const row = component.eligibleVariants.find(entry => same(entry.variant_id, variantId))
    if (row) return `${component.item?.item_name} · ${row.variant?.variant_sku || row.variant?.variant_name || variantId}`
  }
  return 'Variant'
}

watch([() => props.offer?.id, () => props.offer?.revision, () => props.visible, rangeKey, canInventory],
  async ([id, revision, visible], _, cleanup) => {
    const controller = new AbortController()
    cleanup(() => controller.abort())
    pricing.value = null
    inventory.value = null
    readiness.value = null
    errors.value = {}
    loading.value = false
    if (!id || !visible) return
    loading.value = true
    const signal = controller.signal
    const tasks = {
      readiness: comboApi.readiness(id, signal),
      ...(complete.value && props.offer?.base_price && { pricing: comboApi.price(id, selections.value, signal) }),
      ...(canInventory.value && { inventory: comboApi.inventory(id, complete.value ? selections.value.map(row => row.variant_id) : [], signal) })
    }
    const outputs = { readiness, pricing, inventory }
    await Promise.all(Object.entries(tasks).map(async ([key, operation]) => {
      try {
        const result = await operation
        if (signal.aborted) return
        if (result.revision !== revision) errors.value[key] = 'The offer revision changed. Reload the offer to review it.'
        else outputs[key].value = result
      } catch (failure) {
        if (!signal.aborted) errors.value[key] = errorText(failure)
      }
    }))
    if (!signal.aborted) loading.value = false
  }, { immediate: true })

watch(allocationId, () => { events.value = []; historyCursor.value = ''; nextEvent.value = null })
watch([allocationId, historyCursor, () => props.offer?.id, () => props.visible], async ([allocation, cursor, id, visible], previous, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  historyError.value = ''
  historyLoading.value = false
  if (!visible || !id || !allocation || !canInventory.value) return
  historyLoading.value = true
  try {
    const result = await comboApi.history(id, allocation, cursor || undefined, controller.signal)
    if (!controller.signal.aborted) {
      events.value = cursor && previous?.[0] === allocation ? [...events.value, ...result.data] : result.data
      nextEvent.value = result.next_after_id
    }
  } catch (failure) {
    if (!controller.signal.aborted) historyError.value = errorText(failure)
  } finally {
    if (!controller.signal.aborted) historyLoading.value = false
  }
})

const allocationOptions = computed(() => (inventory.value?.stock || []).filter(row => row.allocation_id != null))
watch(allocationOptions, options => {
  if (allocationId.value && !options.some(row => same(row.allocation_id, allocationId.value))) allocationId.value = ''
})
</script>

<template>
  <div class="co-stack">
    <section class="co-panel co-stack" aria-labelledby="combo-pricing-title">
      <h2 id="combo-pricing-title">Pricing preview</h2>
      <p v-if="dirty" class="co-note">This preview uses saved settings. Save your edits to include them.</p>
      <div v-if="offer?.components.length" class="co-form-grid">
        <label v-for="component in offer.components" :key="component.id" class="co-field">{{ component.item?.item_name }}
          <select :value="selections.find(row => same(row.component_id, component.id))?.variant_id || ''"
            :disabled="!eligible(component).length" @change="chosen[component.id] = $event.target.value">
            <option v-if="!eligible(component).length" value="">No eligible variant</option>
            <option v-for="entry in eligible(component)" :key="entry.id" :value="entry.variant_id">
              {{ entry.variant?.variant_name }} · {{ entry.variant?.variant_sku }}
            </option>
          </select>
        </label>
      </div>
      <p v-if="loading" class="co-muted" role="status">Checking saved configuration…</p>
      <p v-if="errors.pricing" class="co-note error" role="alert">{{ errors.pricing }}</p>
      <p v-else-if="!pricing && !loading" class="co-muted">Save a base price and at least two products with eligible variants to request a preview.</p>
      <template v-if="pricing">
        <dl class="co-metrics">
          <div><dt>Base price</dt><dd>{{ money(pricing.base_price) }}</dd></div>
          <div><dt>Configured price</dt><dd>{{ money(pricing.configured_price) }}</dd></div>
          <div v-if="pricing.unit_shipping_weight_kg != null"><dt>Shipping weight per combo</dt><dd>{{ pricing.unit_shipping_weight_kg }} kg</dd></div>
          <div><dt>Minimum price</dt><dd>{{ money(pricing.minimum) }}</dd></div>
          <div><dt>Maximum price</dt><dd>{{ money(pricing.maximum) }}</dd></div>
          <div><dt>Regular reference total</dt><dd>{{ money(pricing.reference_total) }}</dd></div>
          <div><dt>Standalone comparison</dt><dd>{{ money(pricing.standalone_comparison_price) }}</dd></div>
          <div><dt>Customer savings</dt><dd>{{ money(pricing.savings) }}<template v-if="savingsPercent(pricing)"> · {{ savingsPercent(pricing) }}</template></dd></div>
        </dl>
        <div class="co-table-wrap"><table class="co-table co-responsive"><thead><tr><th>Selection</th><th>Regular reference</th><th>Standalone cash</th><th>Addition</th></tr></thead>
          <tbody><tr v-for="row in pricing.components" :key="row.component_id"><td>{{ variantName(row.variant_id) }}</td>
            <td data-label="Regular reference">{{ money(row.reference_price) }}</td><td data-label="Standalone cash">{{ money(row.standalone_comparison_price) }}</td>
            <td data-label="Addition">{{ money(row.price_addition) }}</td></tr></tbody></table></div>
        <p class="co-muted">Standalone cash comparison before delivery and coupons. Additional discounts are excluded.</p>
      </template>
    </section>
    <IndependentComboStock v-if="inventory?.stock_model === 'independent'" :offer="offer" :balance="inventory.balance"
      @adjusted="inventory = { ...inventory, balance: $event, available_complete_combo_quantity: $event.available }" />
    <section v-else class="co-panel co-stack" aria-labelledby="combo-inventory-title">
      <h2 id="combo-inventory-title">Dedicated inventory</h2>
      <p class="co-note">Dedicated stock changes are blocked in the normal application while payment reservation compatibility is pending.</p>
      <p v-if="!canInventory" class="co-muted">Inventory permission is required to view balances and allocation history.</p>
      <template v-else>
        <p v-if="errors.inventory" class="co-note error" role="alert">{{ errors.inventory }}</p>
        <dl v-if="inventory" class="co-metrics"><div><dt>Complete combos for the selected variants</dt><dd>{{ inventory.available_complete_combo_quantity ?? 'Select eligible variants' }}</dd></div></dl>
        <div v-if="inventory?.stock?.length" class="co-table-wrap">
          <table class="co-table co-responsive"><thead><tr><th>Product and variant</th><th>Location</th><th>Physical</th><th>Reserved</th><th>General sellable</th><th>Dedicated</th></tr></thead>
            <tbody><tr v-for="row in inventory.stock" :key="row.stock_id">
              <td>{{ variantName(row.variant_id) }}</td><td data-label="Location">{{ row.location?.name || '—' }} <span class="co-muted">{{ row.location?.location_type }}{{ !row.stock_active || !row.location?.is_active ? ' · Inactive' : '' }}</span></td>
              <td data-label="Physical">{{ row.physical_quantity }}</td><td data-label="Reserved">{{ row.reserved_quantity }}</td>
              <td data-label="General sellable">{{ row.general_sellable_quantity }}</td><td data-label="Dedicated">{{ row.dedicated_quantity }}</td>
            </tr></tbody>
          </table>
        </div>
        <p v-else-if="inventory" class="co-muted">No stock rows for the configured variants.</p>
        <div v-if="canAllocate" class="co-actions" aria-label="Allocation actions unavailable">
          <button v-for="label in ['Allocate stock', 'Increase allocation', 'Decrease allocation', 'Release unused allocation']" :key="label" type="button" class="co-btn" disabled>{{ label }}</button>
        </div>
        <label v-if="allocationOptions.length" class="co-field">Allocation history
          <select v-model="allocationId"><option value="">Choose an allocation</option>
            <option v-for="row in allocationOptions" :key="row.allocation_id" :value="row.allocation_id">{{ variantName(row.variant_id) }} · {{ row.location?.name }}</option>
          </select>
        </label>
        <p v-else-if="inventory" class="co-muted">No allocation history for this offer.</p>
        <p v-if="historyLoading" role="status" class="co-muted">Loading allocation events…</p>
        <p v-if="historyError" class="co-note error" role="alert">{{ historyError }}</p>
        <ul v-if="events.length" class="co-list">
          <li v-for="event in events" :key="event.id" class="co-record">{{ event.event_type }} · {{ event.quantity_delta }} · Balance {{ event.quantity_after }}
            <p class="co-muted">{{ when(event.created_at) }}{{ event.reason ? ` · ${event.reason}` : '' }}</p></li>
        </ul>
        <button v-if="nextEvent" type="button" class="co-btn" :disabled="historyLoading" @click="historyCursor = nextEvent">More allocation events</button>
      </template>
    </section>
    <section class="co-panel co-stack" aria-labelledby="combo-readiness-title">
      <h2 id="combo-readiness-title">Publication readiness</h2>
      <p v-if="readiness && !readiness.publication_enabled" class="co-note">
        Publication is currently disabled.
      </p>
      <p v-if="!showPublish" class="co-note">
        Publication permission is required.
      </p>
      <button v-if="showPublish && offer.status !== 'active'"
        type="button" class="co-btn primary"
        :disabled="dirty || loading || !readiness?.ready || !readiness?.publication_enabled"
        @click="emit('publish', 'active')">
        Publish Combo Offer
      </button>
      <button v-if="showPublish && offer.status === 'active'"
        type="button" class="co-btn"
        :disabled="dirty || loading"
        @click="emit('publish', 'inactive')">
        Deactivate Combo Offer
      </button>
      <p v-if="errors.readiness" class="co-note error" role="alert">{{ errors.readiness }}</p>
      <template v-if="readiness">
        <p class="co-note" :class="{ ok: readiness.ready }">{{ readiness.ready ? 'Configuration ready' : 'Configuration needs attention' }}</p>
        <ul class="co-list">
          <li v-for="[label, codes] in checks" :key="label" class="co-record">
            <strong>{{ label }}</strong> · {{ readiness.issues.some(issue => codes.includes(issue.code)) ? 'Needs attention' : 'Complete' }}
            <p v-for="(issue, index) in readiness.issues.filter(issue => codes.includes(issue.code))" :key="index" class="co-muted">
              {{ issue.component_id ? `${itemName(issue.component_id)} · ` : '' }}{{ issues[issue.code] }}
            </p>
          </li>
        </ul>
      </template>
    </section>
  </div>
</template>
