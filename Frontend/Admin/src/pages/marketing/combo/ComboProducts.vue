<script setup>
import { computed, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, Package, Plus } from 'lucide-vue-next'
import { comboApi } from '@/api/comboOfferApi'
import { catalogImage, errorText, money, move, same } from './comboHelpers.js'

const props = defineProps({ offer: Object, edit: Boolean, busy: Boolean, mutate: Function, visible: Boolean })
const page = ref(1)
const query = ref('')
const rows = ref([])
const pages = ref(1)
const searching = ref(false)
const error = ref('')
const dragging = ref(null)
const components = computed(() => props.offer?.components || [])
const photo = item => catalogImage(item, import.meta.env.VITE_API_URL)
const selected = item => components.value.some(row => same(row.item_id, item.id))

watch(query, () => { page.value = 1 })
watch([query, page, () => props.visible && props.edit], ([search, current, visible], _, cleanup) => {
  if (!visible) return
  const controller = new AbortController()
  searching.value = true
  rows.value = []
  error.value = ''
  const timer = setTimeout(async () => {
    try {
      const result = await comboApi.products({ search: search.trim(), page: current, pageSize: 6 }, controller.signal)
      if (controller.signal.aborted) return
      rows.value = result.data
      pages.value = Math.max(1, result.pagination.totalPages)
    } catch (failure) {
      if (!controller.signal.aborted) error.value = errorText(failure)
    } finally {
      if (!controller.signal.aborted) searching.value = false
    }
  }, 250)
  cleanup(() => { clearTimeout(timer); controller.abort() })
}, { immediate: true })

function order(rows) {
  if (!props.edit || props.busy || rows === components.value) return
  return props.mutate((id, revision) => comboApi.order(id, revision, rows.map(row => row.id)))
}

function startDrag(event, index) {
  if (!props.edit || props.busy) {
    event.preventDefault()
    return
  }
  dragging.value = index
  event.dataTransfer.setData('text/plain', String(index))
}

function drop(index) {
  const source = dragging.value
  dragging.value = null
  if (source != null && source !== index && !props.busy) order(move(components.value, source, index - source))
}

function remove(component) {
  if (window.confirm(`Remove “${component.item?.item_name || 'this product'}” and its variant settings?`)) {
    props.mutate((id, revision) => comboApi.remove(id, revision, component.id))
  }
}
</script>

<template>
  <section class="co-panel co-stack" aria-labelledby="combo-products-title">
    <div class="co-section-head">
      <div><h2 id="combo-products-title">Included products</h2><p class="co-muted">{{ components.length }} of 5 products selected · One unit per product</p></div>
    </div>
    <p v-if="!components.length" class="co-empty">Add products to start configuring this offer.</p>
    <ol v-else class="co-list">
      <li v-for="(component, index) in components" :key="component.id" class="co-record co-line"
          :draggable="edit && !busy" @dragstart="startDrag($event, index)"
          @dragend="dragging = null" @dragover.prevent @drop.prevent="drop(index)">
        <div class="co-product">
          <div class="co-preview"><img v-if="photo(component.item)" :src="photo(component.item)" alt="" draggable="false"><Package v-else :size="21" /></div>
          <div><h3>{{ component.item?.item_name || 'Unavailable product' }}</h3>
            <p class="co-muted">{{ component.item?.item_code }} · {{ component.item?.is_active ? 'Active' : 'Inactive' }}</p>
            <p class="co-muted" v-if="component.item?.shipping_weight">Shipping weight {{ component.item.shipping_weight }} {{ component.item.shipping_weight_unit }}</p>
            <p class="co-muted" v-if="component.item?.warranty">Warranty {{ component.item.warranty.warranty_name || component.item.warranty.name || component.item.warranty.warranty_code }}</p>
          </div>
        </div>
        <div v-if="edit" class="co-actions">
          <button type="button" class="co-btn" :aria-label="`Move ${component.item?.item_name} up`" :disabled="busy || index === 0" @click="order(move(components, index, -1))"><ArrowUp :size="15" /></button>
          <button type="button" class="co-btn" :aria-label="`Move ${component.item?.item_name} down`" :disabled="busy || index === components.length - 1" @click="order(move(components, index, 1))"><ArrowDown :size="15" /></button>
          <button type="button" class="co-btn danger" :disabled="busy" @click="remove(component)">Remove</button>
        </div>
      </li>
    </ol>
    <template v-if="edit">
      <div class="co-toolbar co-catalogue-search"><label class="co-field">Find a catalogue product
        <input v-model="query" type="search" placeholder="Name, item code or variant SKU" maxlength="100">
      </label></div>
      <p v-if="components.length === 5" class="co-note">This combo has reached the five-product limit.</p>
      <p v-if="searching" class="co-muted" role="status">Searching catalogue…</p>
      <p v-else-if="error" class="co-note error" role="alert">{{ error }}</p>
      <p v-else-if="!rows.length" class="co-empty">No matching active products.</p>
      <div v-else class="co-grid">
        <article v-for="item in rows" :key="item.id" class="co-record co-stack">
          <div class="co-product"><div class="co-preview"><img v-if="photo(item)" :src="photo(item)" alt=""><Package v-else :size="20" /></div>
            <div><h3>{{ item.item_name }}</h3><p class="co-muted">{{ item.item_code }} · Active</p>
              <p class="co-muted">Regular price {{ item.regular_price_from == null ? 'unavailable' : `from ${money(item.regular_price_from)}` }}</p></div>
          </div>
          <button class="co-btn" type="button" :disabled="busy || selected(item) || components.length >= 5"
             :aria-label="selected(item) ? `${item.item_name} already selected` : `Add ${item.item_name}`"
             @click="mutate((id, revision) => comboApi.add(id, revision, item.id))">
            <Plus v-if="!selected(item)" :size="15" />{{ selected(item) ? 'Selected' : 'Add product' }}
          </button>
        </article>
      </div>
      <div class="co-paging" v-if="pages > 1"><span class="co-muted">Product results · Page {{ page }} of {{ pages }}</span><div class="co-actions">
        <button class="co-btn" type="button" :disabled="page <= 1 || searching" @click="page--">Previous products</button>
        <button class="co-btn" type="button" :disabled="page >= pages || searching" @click="page++">Next products</button>
      </div></div>
    </template>
  </section>
</template>


<style scoped>
.co-catalogue-search {
  display: flex;
  width: 100%;
  max-width: none;
}

.co-catalogue-search .co-field {
  flex: 1 1 100%;
  width: 100%;
  max-width: none;
  min-width: 0;
}

.co-catalogue-search input[type="search"] {
  width: 100%;
  max-width: none;
  min-height: 40px;
  box-sizing: border-box;
}
</style>
