<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { ArrowLeft, Package, Save } from 'lucide-vue-next'
import { hasPermission } from '@/auth/authorization.js'
import { comboApi } from '@/api/comboOfferApi'
import ComboProducts from './ComboProducts.vue'
import ComboVariants from './ComboVariants.vue'
import ComboImages from './ComboImages.vue'
import ComboReview from './ComboReview.vue'
import { detailPath, editPath, errorText, isConflict, listPath, money, pricePattern, when } from './comboHelpers.js'
import './comboAdmin.css'

const props = defineProps({ mode: { type: String, required: true } })
const route = useRoute()
const router = useRouter()
const offer = ref(null)
const section = ref('basic')
const loading = ref(false)
const busy = ref(false)
const loadError = ref('')
const actionError = ref('')
const notice = ref('')
const conflict = ref(false)
const lostFields = ref({})
const fieldErrors = ref({})
const childDirty = ref({})
const reset = ref(0)
const inventory = ref(null)
const draftCreated = ref(false)

const tabs = [
  ['basic', 'Basic information'], ['products', 'Products'], ['variants', 'Variants'],
  ['images', 'Images'], ['review', 'Pricing, inventory & review']
]
const fields = { name: 'Combo name', sku: 'SKU', slug: 'URL slug', description: 'Description', base_price: 'Base price', packaging_weight: 'Additional packaging weight', packaging_weight_unit: 'Packaging weight unit' }
const blank = () => ({ name: '', sku: '', slug: '', description: '', base_price: '', packaging_weight: '0', packaging_weight_unit: 'kg' })
const form = ref(blank())
const baseline = ref(blank())

const create = computed(() => props.mode === 'create')
const edit = computed(() => props.mode === 'edit' && hasPermission('combo_offers.update') &&
  ['draft', 'inactive', 'active'].includes(offer.value?.status))
const can = action => hasPermission('combo_offers.' + action)
const metadataDirty = computed(() => Object.keys(fields).some(key => form.value[key] !== baseline.value[key]))
const dirty = computed(() => metadataDirty.value || Object.keys(childDirty.value).length > 0)
const blocked = computed(() => busy.value || conflict.value)
const title = computed(() => create.value ? 'Create Combo Offer' : offer.value?.name || (props.mode === 'edit' ? 'Edit Combo Offer' : 'Combo Offer'))
let detailController
let loadSequence = 0

function selectSection(value) {
  section.value = value
  if (!create.value) router.replace({ query: value === 'basic' ? {} : { section: value } })
}

function syncSection() {
  section.value = tabs.some(([key]) => key === route.query.section) && !create.value ? route.query.section : 'basic'
}
watch(() => route.query.section, syncSection)

function metadata(item) {
  return Object.fromEntries(Object.entries(blank()).map(([key, fallback]) => [key, item?.[key] ?? fallback]))
}

function install(item, resetDraft = false) {
  offer.value = item
  if (resetDraft) {
    baseline.value = metadata(item)
    form.value = metadata(item)
    childDirty.value = {}
    fieldErrors.value = {}
    reset.value++
  }
}

async function load({ resetDraft = false, expectedRevision } = {}) {
  detailController?.abort()
  const controller = new AbortController()
  detailController = controller
  const request = ++loadSequence
  const id = route.params.id
  if (!id) return null
  try {
    const item = await comboApi.detail(id, controller.signal)
    if (request !== loadSequence || controller.signal.aborted) return null
    if (expectedRevision !== undefined && item.revision !== expectedRevision) {
      conflict.value = true
      actionError.value = 'Another edit was saved while this offer was refreshing. Reload the latest revision before continuing.'
      return null
    }
    install(item, resetDraft)
    return item
  } catch (failure) {
    if (!controller.signal.aborted && request === loadSequence) {
      if (expectedRevision !== undefined) {
        conflict.value = true
        actionError.value = 'The change was saved, but the offer could not be refreshed. Reload before editing again.'
      } else {
        loadError.value = errorText(failure)
      }
    }
    return null
  }
}

watch([() => route.params.id, () => props.mode], async (_, __, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  detailController?.abort()
  ++loadSequence
  loadError.value = ''
  actionError.value = ''
  notice.value = ''
  conflict.value = false
  draftCreated.value = false
  lostFields.value = {}
  install(null, true)
  syncSection()
  if (create.value) { loading.value = false; return }
  loading.value = true
  await load({ resetDraft: true })
  if (current) loading.value = false
}, { immediate: true })

watch([() => offer.value?.id, () => offer.value?.revision, section], async ([id, revision, current], _, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  inventory.value = null
  if (!id || current !== 'variants' || !hasPermission('inventory.view')) return
  try {
    const result = await comboApi.inventory(id, [], controller.signal)
    if (!controller.signal.aborted && result.revision === revision) inventory.value = result
  } catch {
    // The review section surfaces inventory API errors and offers a page reload.
  }
})

function markDirty(key, value) {
  if (value) childDirty.value[key] = true
  else delete childDirty.value[key]
}

function canLeave() {
  if (busy.value) return false
  return !dirty.value || window.confirm('Leave this offer and discard your unsaved changes?')
}
onBeforeRouteLeave(canLeave)
onBeforeRouteUpdate((to, from) => to.path === from.path || canLeave())
function beforeUnload(event) {
  if (dirty.value || busy.value) { event.preventDefault(); event.returnValue = '' }
}
window.addEventListener('beforeunload', beforeUnload)
onBeforeUnmount(() => {
  ++loadSequence
  detailController?.abort()
  window.removeEventListener('beforeunload', beforeUnload)
})

function handle(failure) {
  if (isConflict(failure)) {
    conflict.value = true
    actionError.value = 'Another administrator saved this offer. Your unsaved input is still here. Reload before trying again.'
  } else {
    actionError.value = errorText(failure)
    const message = failure?.response?.data?.message || ''
    const field = Object.keys(fields).find(key => message.toLowerCase().includes(key.replace('_', ' ')))
    if (field) fieldErrors.value[field] = message
  }
}

async function mutate(operation) {
  if (blocked.value || !offer.value) return false
  busy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    const result = await operation(offer.value.id, offer.value.revision)
    if (!await load({ expectedRevision: result.revision })) return false
    notice.value = 'Changes saved.'
    return true
  } catch (failure) {
    handle(failure)
    return false
  } finally {
    busy.value = false
  }
}

async function reload() {
  if (busy.value) return
  if (Object.keys(childDirty.value).length &&
      !window.confirm('Reload the latest offer and discard unsaved variant and image edits?')) return
  const input = { ...form.value }
  const original = { ...baseline.value }
  busy.value = true
  loadError.value = ''
  try {
    const item = await load({ resetDraft: true })
    if (!item) return
    lostFields.value = {}
    for (const key of Object.keys(fields)) {
      if (input[key] === original[key] || input[key] === baseline.value[key]) continue
      if (original[key] === baseline.value[key]) form.value[key] = input[key]
      else lostFields.value[key] = input[key]
    }
    conflict.value = false
    actionError.value = ''
    notice.value = 'Latest revision loaded.'
  } finally {
    busy.value = false
  }
}

function validate() {
  const values = Object.fromEntries(Object.entries(form.value).map(([key, value]) => [key, String(value ?? '').trim()]))
  const failed = {}
  if (!values.name || values.name.length > 255) failed.name = 'Enter a name of up to 255 characters.'
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(values.sku)) failed.sku = 'Use up to 100 letters, numbers, dots, underscores or hyphens.'
  if (values.slug.length > 191 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(values.slug)) failed.slug = 'Enter a URL slug using letters, numbers and single hyphens.'
  if (values.base_price && (!pricePattern.test(values.base_price) || Number(values.base_price) <= 0)) failed.base_price = 'Enter a positive LKR amount with up to two decimals.'
  if (!/^\d{1,7}(?:\.\d{1,3})?$/.test(values.packaging_weight)) failed.packaging_weight = 'Enter a nonnegative weight with up to three decimal places.'
  if (values.description.length > 16000) failed.description = 'Use up to 16,000 characters.'
  fieldErrors.value = failed
  return Object.keys(failed).length ? null : { ...values, base_price: values.base_price || null, description: values.description || null, currency: 'LKR' }
}

async function saveBasic() {
  if (blocked.value || draftCreated.value) return
  const values = validate()
  if (!values) return
  if (!create.value) {
    if (await mutate((id, revision) => comboApi.update(id, { ...values, revision }))) {
      form.value = metadata(offer.value)
      baseline.value = metadata(offer.value)
      lostFields.value = {}
    }
    return
  }
  busy.value = true
  actionError.value = ''
  let target
  try {
    const saved = await comboApi.create(values)
    form.value = metadata(saved)
    baseline.value = metadata(saved)
    draftCreated.value = true
    notice.value = 'Draft created.'
    if (can('view')) target = can('update') ? editPath(saved.id) : detailPath(saved.id)
  } catch (failure) {
    handle(failure)
  } finally {
    busy.value = false
  }
  if (target) await router.replace(target)
}

async function duplicate() {
  if (blocked.value || !offer.value) return
  busy.value = true
  let result
  try {
    result = await comboApi.duplicate(offer.value.id, offer.value.revision)
    notice.value = 'Draft duplicated.'
  } catch (failure) {
    handle(failure)
  } finally {
    busy.value = false
  }
  if (result && !dirty.value) await router.push(detailPath(result.id))
}

function archive() {
  if (window.confirm(`Archive “${offer.value.name}”? The offer will remain in the history.`)) {
    mutate((id, revision) => comboApi.archive(id, revision))
  }
}
</script>

<template>
  <main class="combo-admin co-workspace co-stack">
    <header class="co-header">
      <div><RouterLink v-if="can('view')" :to="listPath" class="co-crumb"><ArrowLeft :size="13" /> Combo Offers</RouterLink>
        <div class="co-line"><h1>{{ title }}</h1><span v-if="offer" class="co-status" :data-status="offer.status">{{ offer.status }}</span></div>
        <p class="co-muted">{{ offer ? `${offer.sku} · Revision ${offer.revision}` : 'Save the basic information to create an incomplete draft.' }}</p>
      </div>
      <div v-if="offer" class="co-actions">
        <RouterLink v-if="props.mode === 'view' && can('update') && ['draft', 'inactive', 'active'].includes(offer.status)" :to="editPath(offer.id)" class="co-btn primary">Edit Combo Offer</RouterLink>
        <RouterLink v-if="props.mode === 'edit'" :to="detailPath(offer.id)" class="co-btn">View offer</RouterLink>
        <button v-if="can('create') && can('view')" type="button" class="co-btn" :disabled="blocked" @click="duplicate">Duplicate</button>
        <button v-if="can('archive') && offer.status !== 'archived'" type="button" class="co-btn danger" :disabled="blocked || dirty" @click="archive">Archive</button>
      </div>
    </header>

    <div v-if="conflict || loadError || actionError" class="co-note error" role="alert">
      <div class="co-line"><span>{{ actionError || loadError }}</span>
        <button v-if="!create && (conflict || loadError)" type="button" class="co-btn" :disabled="busy" @click="reload">Reload latest offer</button>
      </div>
    </div>
    <p v-if="notice" class="co-note ok" role="status">{{ notice }}</p>
    <div v-if="Object.keys(lostFields).length" class="co-note" role="status">
      The server also changed these fields. The form shows the server values. Review your previous input before editing.
      <ul><li v-for="(value, key) in lostFields" :key="key"><strong>{{ fields[key] }}</strong> · {{ value || '(empty)' }}</li></ul>
    </div>
    <p v-if="loading" class="co-muted" role="status">Loading Combo Offer…</p>
    <template v-else-if="offer || create">
      <nav v-if="offer" class="co-tabs" aria-label="Combo Offer sections">
        <button v-for="[value, label] in tabs" :key="value" type="button" :aria-pressed="section === value" @click="selectSection(value)">{{ label }}</button>
      </nav>
      <section v-show="section === 'basic'" class="co-panel co-stack">
        <div class="co-section-head">
          <div>
            <h2>Basic information</h2>
            <p class="co-muted">Manage the combo identity, pricing and packaging information.</p>
          </div>
        </div>
        <form v-if="create || edit" class="co-stack" novalidate @submit.prevent="saveBasic">
          <div class="co-form-grid">
            <label v-for="(label, key) in fields" :key="key" class="co-field" :class="{ full: key === 'description' }">
              {{ label }}{{ key === 'base_price' ? ' (LKR)' : '' }}
              <textarea v-if="key === 'description'" v-model="form[key]" maxlength="16000" :disabled="busy || draftCreated" />
              <select v-else-if="key === 'packaging_weight_unit'" :name="key" v-model="form[key]" :disabled="busy || draftCreated">
                <option value="kg">Kilograms</option>
                <option value="g">Grams</option>
              </select>
              <input v-else :name="key" v-model="form[key]" :required="key !== 'base_price'" :inputmode="['base_price', 'packaging_weight'].includes(key) ? 'decimal' : undefined"
                :disabled="busy || draftCreated" :maxlength="{ name: 255, sku: 100, slug: 191, base_price: 16 }[key]"
                :aria-invalid="Boolean(fieldErrors[key]) || undefined" :aria-describedby="fieldErrors[key] ? 'combo-error-' + key : undefined">
              <small v-if="fieldErrors[key]" :id="'combo-error-' + key">{{ fieldErrors[key] }}</small>
            </label>
          </div>
          <div class="co-actions">
            <button type="submit" class="co-btn primary" :disabled="blocked || draftCreated || (!create && !metadataDirty)"><Save :size="16" />{{ create ? 'Create draft' : 'Save basic information' }}</button>
            <span v-if="dirty" class="co-muted">Unsaved changes</span>
          </div>
        </form>
        <dl v-else class="co-audit">
          <div><dt>Name</dt><dd>{{ offer.name }}</dd></div><div><dt>SKU</dt><dd>{{ offer.sku }}</dd></div>
          <div><dt>Additional packaging weight</dt><dd>{{ offer.packaging_weight }} {{ offer.packaging_weight_unit }}</dd></div>
          <div><dt>URL slug</dt><dd>{{ offer.slug }}</dd></div><div><dt>Base price</dt><dd>{{ money(offer.base_price) }}</dd></div>
          <div><dt>Description</dt><dd>{{ offer.description || '—' }}</dd></div>
        </dl>
        <dl v-if="offer" class="co-audit">
          <div><dt>Created</dt><dd>{{ when(offer.created_at) }}</dd></div><div><dt>Created by</dt><dd>{{ offer.created_by ?? '—' }}</dd></div>
          <div><dt>Last modified</dt><dd>{{ when(offer.updated_at) }}</dd></div><div><dt>Modified by</dt><dd>{{ offer.updated_by ?? '—' }}</dd></div>
          <div v-if="offer.archived_at"><dt>Archived</dt><dd>{{ when(offer.archived_at) }}</dd></div>
        </dl>
        <button
          v-if="offer && can('publish') && offer.status !== 'archived'"
          type="button"
          class="co-btn"
          :class="offer.status === 'active' ? 'danger' : 'primary'"
          :disabled="blocked || dirty"
          @click="mutate((id, revision) => comboApi.status(
            id,
            revision,
            offer.status === 'active' ? 'inactive' : 'active'
          ))"
        >
          {{ offer.status === 'active' ? 'Deactivate' : 'Activate' }}
        </button>

        <button v-if="offer && can('publish') && offer.status !== 'archived' && offer.status !== 'active'"
          class="co-btn" type="button" :disabled="blocked" @click="mutate((id, revision) => comboApi.status(id, revision, offer.status === 'draft' ? 'inactive' : 'draft'))">
          {{ offer.status === 'draft' ? 'Mark inactive' : 'Return to draft' }}
        </button>
      </section>
      <template v-if="offer">
        <ComboProducts v-show="section === 'products'" :offer="offer" :edit="edit" :busy="blocked" :mutate="mutate" :visible="section === 'products'" />
        <section v-show="section === 'variants'" class="co-panel co-stack">
          <h2>Variant configuration</h2>
          <p v-if="!offer.components.length" class="co-empty"><Package :size="16" /> Add a product before configuring variants.</p>
          <ComboVariants v-for="component in offer.components" :key="component.id" :component="component" :edit="edit" :busy="blocked"
            :reset="reset" :mutate="mutate" :visible="section === 'variants'" :inventory="inventory" @dirty="markDirty" />
        </section>
        <ComboImages v-show="section === 'images'" :images="offer.images" :edit="edit" :busy="blocked" :reset="reset" :mutate="mutate" @dirty="markDirty" />
        <ComboReview v-show="section === 'review'" :offer="offer" :dirty="dirty" :visible="section === 'review'"
          @publish="status => mutate((id, revision) => comboApi.status(id, revision, status))" />
      </template>
    </template>
  </main>
</template>
