<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Package } from 'lucide-vue-next'
import { comboApi } from '@/api/comboOfferApi'
import { catalogImage, eligible, errorText, money, pricePattern, same } from './comboHelpers.js'

const props = defineProps({
  component: Object, edit: Boolean, busy: Boolean, mutate: Function, inventory: Object, visible: Boolean, reset: Number
})
const emit = defineEmits(['dirty'])
const open = ref(false)
const rows = ref([])
const productImages = ref([])
const draft = ref({})
const original = ref('')
const page = ref(1)
const pages = ref(1)
const query = ref('')
const error = ref('')
const loading = ref(false)
const key = () => `variants:${props.component.id}`
const dirty = computed(() => JSON.stringify(draft.value) !== original.value)
const valid = computed(() => Object.values(draft.value).every(row => pricePattern.test(row.price_addition)) &&
  Object.keys(draft.value).length <= 100)
const simple = computed(() => props.component.eligibleVariants.length === 1 && props.component.eligibleVariants[0].variant?.is_default)
const itemImage = item => catalogImage(item, import.meta.env.VITE_API_URL)
const selectedImageUrl = variantId => itemImage({ images: [assignedImage(variantId)] })
function saved() {
  const entries = props.component.eligibleVariants.map(row => [String(row.variant_id), {
    variant_id: row.variant_id, is_enabled: Boolean(row.is_enabled), price_addition: String(row.price_addition ?? '0.00'), image_id: row.image_id == null ? null : String(row.image_id)
  }])
  draft.value = Object.fromEntries(entries)
  original.value = JSON.stringify(draft.value)
}
saved()
watch(() => props.component.eligibleVariants, () => { if (!dirty.value) saved() })
watch(() => props.reset, saved)
watch(dirty, value => emit('dirty', key(), value))
onBeforeUnmount(() => emit('dirty', key(), false))
watch(query, () => { page.value = 1 })

watch([open, query, page, () => props.visible], ([expanded, term, current, visible], _, cleanup) => {
  if (!expanded || !visible || !props.edit) return
  const controller = new AbortController()
  loading.value = true
  error.value = ''
  rows.value = []
  const timer = setTimeout(async () => {
    try {
      const response = await comboApi.variants(props.component.item_id, { page: current, pageSize: 12, search: term.trim() }, controller.signal)
      if (!controller.signal.aborted) {
        rows.value = response.data
        productImages.value = response.configurable_images || []
        pages.value = Math.max(1, response.pagination.totalPages)
      }
    } catch (failure) {
      if (!controller.signal.aborted) error.value = errorText(failure)
    } finally {
      if (!controller.signal.aborted) loading.value = false
    }
  }, 200)
  cleanup(() => { clearTimeout(timer); controller.abort() })
})

function toggle(variant, checked) {
  const row = draft.value[variant.id]
  if (row) row.is_enabled = checked
  else if (checked) draft.value[variant.id] = { variant_id: variant.id, price_addition: '0.00', is_enabled: true, image_id: null }
}

function assignedImage(variantId) {
  return productImages.value.find(image => same(image.id, draft.value[variantId]?.image_id))
}

function allocated(variantId) {
  if (!props.inventory?.stock) return '—'
  const stocks = props.inventory.stock.filter(row => same(row.variant_id, variantId))
  return stocks.length ? stocks.map(row => `${row.location?.name || 'Location'} ${row.dedicated_quantity}`).join(' · ') : '0.000'
}

function attributes(variant) {
  return Object.entries((() => {
    let attributes = variant.attributes;
    for (let i = 0; i < 2 && typeof attributes === 'string'; i++) {
      try {
        attributes = JSON.parse(attributes);
      } catch {
        return {};
      }
    }
    return attributes && typeof attributes === 'object'
      && !Array.isArray(attributes) ? attributes : {};
  })()).map(([name, value]) => `${name.replace(/_/g, ' ')} ${String(value)}`)
    .concat((variant.colors || []).map(color => color.color_name)).join(' · ')
}

async function save() {
  if (!valid.value || !dirty.value) return
  const ok = await props.mutate((id, revision) => comboApi.setVariants(id, revision, props.component.id, Object.values(draft.value)))
  if (ok) { await nextTick(); saved() }
}
</script>

<template>
  <article class="co-record co-stack">
    <div class="co-line">
      <div class="co-product">
        <div class="co-preview"><img v-if="itemImage(component.item)" :src="itemImage(component.item)" alt=""><Package v-else :size="20" /></div>
        <div><h3>{{ component.item?.item_name }}</h3><p class="co-muted">{{ simple ? 'Includes the default catalogue variant' : component.item?.item_code }}</p></div>
      </div>
      <button v-if="edit" type="button" class="co-btn" :aria-expanded="open" @click="open = !open">{{ open ? 'Hide catalogue variants' : 'Configure variants' }}</button>
    </div>
    <p v-if="!eligible(component).length" class="co-note">No active eligible variant is saved for this product.</p>
    <ul v-if="component.eligibleVariants.length" class="co-list">
      <li v-for="entry in component.eligibleVariants" :key="entry.id" class="co-muted">
        <strong>{{ entry.variant?.variant_name ?? 'Unavailable variant' }}</strong> · {{ entry.variant?.variant_sku }} ·
        {{ entry.is_enabled && entry.variant?.is_active ? 'Eligible' : 'Disabled' }} · Addition {{ money(entry.price_addition) }}
        <span v-if="attributes(entry.variant || {})"> · {{ attributes(entry.variant) }}</span>
      </li>
    </ul>
    <template v-if="open && edit">
      <div class="co-toolbar"><label class="co-field">Find a variant<input v-model="query" type="search" maxlength="100" placeholder="Name or variant SKU"></label>
        <button type="button" class="co-btn primary" :disabled="busy || !valid || !dirty" @click="save">Save variants</button>
      </div>
      <p v-if="dirty && !valid" class="co-note error" role="alert">Use non-negative additions with up to two decimals and configure at most 100 variants.</p>
      <p v-if="loading" class="co-muted" role="status">Loading variants…</p>
      <p v-else-if="error" class="co-note error" role="alert">{{ error }}</p>
      <p v-else-if="!rows.length" class="co-empty">No matching variants.</p>
      <div v-else class="co-grid">
        <section v-for="variant in rows" :key="variant.id" class="co-record co-stack">
          <div class="co-product"><div class="co-preview"><img v-if="itemImage(variant)" :src="itemImage(variant)" alt=""><Package v-else :size="20" /></div>
            <div><h3>{{ variant.variant_name }}</h3><p class="co-muted">{{ variant.variant_sku }}{{ variant.is_default ? ' · Default' : '' }}</p></div></div>
          <p class="co-muted" v-if="attributes(variant)">{{ attributes(variant) }}</p>
          <p class="co-muted">Standalone {{ money(variant.standalone_cash_price) }}<template v-if="variant.sellable_quantity != null"> · General stock {{ variant.sellable_quantity }}</template></p>
          <p v-if="inventory?.stock" class="co-muted">Dedicated {{ allocated(variant.id) }}</p>
          <p class="co-muted" v-if="!variant.publication_eligible">{{ variant.is_active ? 'Publication requires a current reference price.' : 'Inactive variant' }}</p>
          <label class="co-check"><input type="checkbox" :checked="draft[variant.id]?.is_enabled"
            :disabled="busy || (!variant.is_active && !draft[variant.id]?.is_enabled)" @change="toggle(variant, $event.target.checked)">
            Eligible for this combo</label>
          <label v-if="draft[variant.id]?.is_enabled" class="co-field">Variant image
            <select name="combo-variant-image" :aria-label="'Variant image for ' + variant.variant_sku" :value="draft[variant.id].image_id ?? ''" :disabled="busy"
              @change="draft[variant.id].image_id = $event.target.value || null">
              <option value="">Use component image</option>
              <option v-if="draft[variant.id].image_id && !assignedImage(variant.id)" :value="draft[variant.id].image_id">Previous image unavailable</option>
              <option v-for="image in productImages" :key="image.id" :value="image.id">{{ image.alt_text || image.name }}</option>
            </select>
          </label>
          <div v-if="draft[variant.id]?.is_enabled && assignedImage(variant.id)" class="co-preview">
            <img :src="selectedImageUrl(variant.id)" alt="Selected variant image" />
          </div>
          <label v-if="draft[variant.id]?.is_enabled" class="co-field">Additional price (LKR)
            <input v-model.trim="draft[variant.id].price_addition" inputmode="decimal" maxlength="16" :disabled="busy"
              :aria-invalid="!pricePattern.test(draft[variant.id].price_addition) || undefined"></label>
        </section>
      </div>
      <div v-if="pages > 1" class="co-paging"><span class="co-muted">Variants · Page {{ page }} of {{ pages }}</span><div class="co-actions">
        <button class="co-btn" type="button" :disabled="page <= 1 || loading" @click="page--">Previous variants</button>
        <button class="co-btn" type="button" :disabled="page >= pages || loading" @click="page++">Next variants</button>
      </div></div>
    </template>
  </article>
</template>
