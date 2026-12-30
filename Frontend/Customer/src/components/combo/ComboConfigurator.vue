<script setup>
import ComboWishlistButton from './ComboWishlistButton.vue'
import { metaComboItem, trackMetaCommerce } from '@/services/analytics'
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { cartMode, comboCartRequest, startComboCheckout } from '@/services/comboCart'
import { previewComboConfiguration } from '@/services/comboCatalogue'
import { formatComboAmount } from '@/utils/comboCatalogue'
import { getResponsiveImageUrl } from '@/utils/mediaUrl'
import { formatAttributeLabel, formatMeasure } from '@/utils/measure.js'
import { isColorKey, normalizeAttributes, variantColors } from '@/utils/variantSelection.js'
import ProductDetails from '@/pages/ProductDetails.vue'
import ComboVariantPicker from './ComboVariantPicker.vue'

const props = defineProps({ offer: { type: Object, required: true }, editLine: Object, editMode: String })
const router = useRouter()
const route = useRoute()

const quantity = ref(props.editLine?.quantity || 1)
const initialSelections = ref(props.editLine?.selections ?? null)
const adding = ref(false)
const saved = ref(false)
const cartError = ref('')
const revision = ref(props.offer.revision)
const response = ref(null)
const drafts = ref(Object.fromEntries((props.editLine?.selections || []).map(
  ({ component_id, variant_id }) => [component_id, variant_id]
)))
const completed = ref([])
const activeId = ref(null)
const wantReview = ref(false)
const pending = ref(true)
const failure = ref('')
const notice = ref('')
const retry = ref(0)
const focusTarget = ref(null)

const components = computed(() => response.value?.components || [])
const interactive = components
const current = computed(() => interactive.value.find(component => component.id === activeId.value) ||
  interactive.value.find(component => !completed.value.includes(component.id)))
const position = computed(() => components.value.findIndex(component => component.id === current.value?.id))
const variant = computed(() => current.value?.variants.find(option => option.id === drafts.value[current.value.id]) ||
  (current.value?.variants.length === 1 ? current.value.variants[0] : undefined))
const displayVariant = computed(() => variant.value || current.value?.variants.find(option => option.is_default) || current.value?.variants[0])
const reviewing = computed(() => wantReview.value && response.value?.confirmed && !pending.value && !failure.value)
const fixed = computed(() => components.value.filter(component => component.variants.length === 1 && component.variants[0].in_stock))
const selections = computed(() => {
  if (initialSelections.value) return initialSelections.value
  const fixedById = new Map(fixed.value.map(component => [component.id, component.variants[0].id]))
  return components.value.flatMap(component => {
    const keepSelection = props.offer.available_quantity != null ||
      current.value?.id === component.id || completed.value.includes(component.id)
    const variantId = fixedById.get(component.id) || (keepSelection ? drafts.value[component.id] : '')
    return variantId ? [{ component_id: component.id, variant_id: variantId }] : []
  })
})
const inputKey = computed(() => JSON.stringify({
  revision: revision.value,
  selections: selections.value,
  quantity: quantity.value,
  confirm: wantReview.value
}))
let fulfilledKey

watch([inputKey, retry], async ([key, attempt], previous, cleanup) => {
  if (key === fulfilledKey && response.value && attempt === previous?.[1]) {
    pending.value = false
    failure.value = ''
    return
  }
  const request = new AbortController()
  cleanup(() => request.abort())
  const input = JSON.parse(key)
  pending.value = true
  failure.value = ''
  try {
    const preview = await previewComboConfiguration(props.offer.slug, input, request.signal)
    if (request.signal.aborted || key !== inputKey.value) return
    fulfilledKey = key
    response.value = preview
    if (initialSelections.value) {
      initialSelections.value = null
      if (preview.complete && preview.available) {
        completed.value = []
        wantReview.value = false
      } else {
        notice.value = 'The saved configuration is no longer available. Review your selections.'
      }
    }
  } catch (error) {
    if (request.signal.aborted || key !== inputKey.value) return
    const result = error.response?.data
    if (result?.code === 'STALE_COMBO_REVISION' && result.data?.revision !== revision.value) {
      notice.value = result.message
      completed.value = []
      wantReview.value = false
      revision.value = result.data.revision
      return
    }
    if (result?.code === 'INELIGIBLE_VARIANT' && result.data?.valid_component_ids) {
      const valid = new Set(result.data.valid_component_ids)
      for (const entry of input.selections) if (!valid.has(entry.component_id)) delete drafts.value[entry.component_id]
      completed.value = completed.value.filter(id => valid.has(id))
      notice.value = result.message
      wantReview.value = false
      // A changed fixed option may have been auto-included from the last response.
      response.value = null
      initialSelections.value = null
      return
    }
    failure.value = result?.message || 'Could not check this configuration. Try again.'
  } finally {
    if (!request.signal.aborted && key === inputKey.value) pending.value = false
  }
}, { immediate: true })

// ---------- Cart ----------
const maxQuantity = computed(() => Math.min(999, Math.max(0, Number(response.value?.available_quantity ?? props.offer.available_quantity ?? 1))))
const canSubmit = computed(() => Boolean(props.offer.cart_enabled && reviewing.value && !adding.value))
const canCheckout = computed(() => canSubmit.value && props.offer.available_quantity != null)
const canSave = computed(() => canSubmit.value && !saved.value)

function configuration() {
  return { slug: props.offer.slug, revision: response.value.revision, quantity: quantity.value,
    selections: response.value.selections.map(({ component_id, variant_id }) => ({ component_id, variant_id })) }
}

async function checkout() {
  if (!canCheckout.value) return
  adding.value = true
  cartError.value = ''
  try {
    const mode = cartMode()
    const path = await startComboCheckout(configuration(), mode)
    const allowed = mode === 'guest' ? /^[/]checkout[/]address[/][a-f0-9]{64}$/ : /^[/]checkout[/][a-f0-9]{64}$/
    if (typeof path !== 'string' || !allowed.test(path)) throw new Error('Invalid checkout response.')
    sessionStorage.setItem(`southWestCheckoutReturn:${path.split('/').at(-1)}`, route.fullPath)
    await router.push(path)
  } catch (error) {
    cartError.value = error.response?.data?.message || 'Unable to start combo checkout. Try again.'
  } finally {
    adding.value = false
  }
}

function changeQuantity(step) {
  if (adding.value || saved.value) return
  quantity.value = Math.min(maxQuantity.value, Math.max(1, quantity.value + step))
  cartError.value = ''
}

async function saveToCart() {
  if (!canSave.value) return
  adding.value = true
  cartError.value = ''
  const mode = props.editLine ? props.editMode : cartMode()
  const data = configuration()
  const submittedPrice = comboUnit.value
  try {
    await comboCartRequest(props.editLine ? 'patch' : 'post', { mode, key: props.editLine?.key, data })
    saved.value = true
    if (!props.editLine) trackMetaCommerce('AddToCart', [metaComboItem(props.offer, data.quantity, submittedPrice)])
    if (props.editLine) {
      await router.push({ path: '/cart', query: mode === 'guest' && cartMode() === 'customer' ? { guest: '1' } : {} })
    }
  } catch (error) {
    const result = error.response?.data
    cartError.value = result?.message || 'Unable to save this combo. Try again.'
    if (result?.code === 'STALE_COMBO_REVISION' && result.data?.revision) {
      notice.value = cartError.value
      completed.value = []
      wantReview.value = false
      revision.value = result.data.revision
    }
  } finally {
    adding.value = false
  }
}

// ---------- Prices ----------
function positiveAmount(value) {
  if (value == null || value === '') return null
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0 ? amount : null
}

const comboUnit = computed(() => positiveAmount(response.value?.configured_price ?? response.value?.indicative_price))
const stepPrice = computed(() => positiveAmount(displayVariant.value?.standalone_price) ?? positiveAmount(displayVariant.value?.regular_price))
const stepRegular = computed(() => positiveAmount(displayVariant.value?.regular_price))
const regularTotal = computed(() => positiveAmount(response.value?.standalone_total))
const discountTotal = computed(() => positiveAmount(response.value?.savings_total))
const totalAmount = computed(() => positiveAmount(response.value?.configured_total))

const unavailable = computed(() =>
  wantReview.value && !pending.value && !failure.value && response.value &&
  !(response.value.complete && response.value.available)
)

// ---------- Steps ----------
const lastStep = computed(() => position.value === components.value.length - 1)
const previousStep = computed(() => [...interactive.value].reverse().find(component =>
  components.value.indexOf(component) < position.value
))
const stepIndex = computed(() => wantReview.value ? components.value.length : Math.max(position.value, 0))
const stepItems = computed(() => {
  const active = stepIndex.value
  const items = components.value.map((component, index) => ({
    key: component.id,
    label: component.name,
    component,
    state: index === active ? 'current' : completed.value.includes(component.id) ? 'done' : 'upcoming'
  }))
  items.push({
    key: 'summary',
    label: 'Summary',
    component: null,
    state: active >= components.value.length ? 'current' : 'upcoming'
  })
  return items
})

async function focusStep() {
  await nextTick()
  focusTarget.value?.focus({ preventScroll: true })
  focusTarget.value?.scrollIntoView({ block: 'start' })
}

function edit(component) {
  const index = components.value.indexOf(component)
  if (index < 0 || !interactive.value.some(entry => entry.id === component.id)) return
  saved.value = false
  cartError.value = ''
  if (props.offer.available_quantity == null) {
    completed.value = completed.value.filter(id => components.value.findIndex(entry => entry.id === id) < index)
  }
  activeId.value = component.id
  wantReview.value = false
  focusStep()
}

function goToStep(step) {
  if (step.state !== 'done' || !step.component || adding.value) return
  edit(step.component)
}

function confirmStep() {
  if (pending.value || failure.value || !variant.value?.in_stock) return
  // Read the next step BEFORE marking this one complete. Once it is complete,
  // `current` already points at the next product and the summary would open too early.
  const index = position.value
  const id = current.value.id
  const next = components.value[index + 1]
  completed.value = [...new Set([...completed.value, id])]
  if (next) activeId.value = next.id
  else wantReview.value = true
  focusStep()
}

function chooseVariant(id) {
  wantReview.value = false
  saved.value = false
  completed.value = completed.value.filter(key => key !== current.value.id)
  drafts.value[current.value.id] = id
}


// ---------- Summary details ----------
function chosenVariant(component) {
  const id = response.value?.selections.find(selection => selection.component_id === component.id)?.variant_id
  return component.variants.find(option => option.id === id) ||
    component.variants.find(option => option.id === drafts.value[component.id]) ||
    (component.variants.length === 1 ? component.variants[0] : undefined)
}

function regularPriceFor(component) {
  const chosen = chosenVariant(component)
  if (!chosen) return null
  const regular = positiveAmount(chosen.regular_price)
  const standalone = positiveAmount(chosen.standalone_price)
  return regular !== null && standalone !== null ? Math.min(regular, standalone) : regular ?? standalone
}

function summaryImage(component) {
  const chosen = chosenVariant(component)
  return getResponsiveImageUrl(chosen?.image || component.image || component.images?.[0]) || ''
}

function summaryDetails(component) {
  const chosen = chosenVariant(component)
  if (!chosen) return []

  const rows = []
  if (chosen.variant_name) rows.push({ label: 'Variant', value: chosen.variant_name })

  const colours = variantColors(chosen).map(color => color.name).filter(Boolean)
  if (colours.length) rows.push({ label: 'Colour', value: colours.join(' + ') })

  for (const [key, value] of Object.entries(normalizeAttributes(chosen.attributes))) {
    if (!String(key).trim() || isColorKey(key) || value == null) continue
    const text = String(value).trim()
    if (!text || text.toLowerCase() === 'default') continue
    rows.push({ label: formatAttributeLabel(key), value: formatMeasure(key, value) })
  }

  if (chosen.variant_sku) rows.push({ label: 'SKU', value: chosen.variant_sku })
  return rows
}
</script>

<template>
  <section class="combo-wizard" aria-label="Configure your combo">

    <!-- Stepper -->
    <header v-if="components.length" ref="focusTarget" class="wizard-progress" tabindex="-1">
      <div class="wizard-heading">
        <div>
          <h2 class="wizard-title">{{ offer.name }}</h2>
        </div>
        <p class="wizard-count">Step {{ stepIndex + 1 }} of {{ stepItems.length }}</p>
      </div>

      <ol class="wizard-steps" aria-label="Combo progress">
        <li
          v-for="(step, index) in stepItems"
          :key="step.key"
          class="wizard-step"
          :class="[step.state, { 'line-done': index <= stepIndex }]"
        >
          <button
            type="button"
            class="step-button"
            :disabled="step.state !== 'done' || adding"
            :aria-current="step.state === 'current' ? 'step' : undefined"
            @click="goToStep(step)"
          >
            <span class="step-node" aria-hidden="true">
              <svg v-if="step.state === 'done'" viewBox="0 0 24 24"><path d="m5.5 12.5 4.2 4.2L18.5 8" /></svg>
              <svg v-else-if="step.key === 'summary'" viewBox="0 0 24 24"><path d="M9 6h11 M9 12h11 M9 18h11 M4 6h.01 M4 12h.01 M4 18h.01" /></svg>
              <template v-else>{{ index + 1 }}</template>
            </span>
            <span class="step-label">{{ step.label }}</span>
          </button>
        </li>
      </ol>
    </header>

    <p v-if="notice" class="wizard-notice" role="status">{{ notice }}</p>

    <div v-if="failure" class="wizard-notice error" role="alert">
      <span>{{ failure }}</span>
      <button type="button" class="link" @click="retry++">Try again</button>
    </div>

    <!-- Final summary -->
    <section v-if="wantReview && components.length" class="wizard-summary" aria-labelledby="summary-title">
      <div class="summary-main">
        <div class="summary-title-row">
          <h2 id="summary-title" class="summary-title">Review your combo</h2>
          <ComboWishlistButton v-if="!editLine" :offer="offer" detail />
        </div>
        <p class="muted">{{ offer.name }}</p>

        <ul class="summary-items">
          <li v-for="component in components" :key="component.id" class="summary-item">
            <div class="summary-thumb">
              <img
                v-if="summaryImage(component)"
                :src="summaryImage(component)"
                :alt="component.name"
                loading="lazy"
                decoding="async"
              >
              <span v-else aria-hidden="true">{{ String(component.name || '?').charAt(0).toUpperCase() }}</span>
            </div>

            <div class="summary-info">
              <span class="summary-index">Quantity {{ quantity }}</span>
              <strong>{{ component.name }}</strong>
              <span v-if="component.brand" class="muted">{{ component.brand }}</span>

              <dl v-if="summaryDetails(component).length" class="summary-specs">
                <div v-for="row in summaryDetails(component)" :key="row.label">
                  <dt>{{ row.label }}</dt>
                  <dd>{{ row.value }}</dd>
                </div>
              </dl>
            </div>

            <div class="summary-side">
              <strong v-if="regularPriceFor(component) !== null" class="summary-price">
                {{ formatComboAmount(regularPriceFor(component)) }}
              </strong>
              <button type="button" class="link" :disabled="adding" @click="edit(component)">Change</button>
            </div>
          </li>
        </ul>
      </div>

      <aside class="summary-total" aria-live="polite">
        <h3>Order summary</h3>

        <dl class="total-rows">
          <div v-if="regularTotal !== null">
            <dt>Total standalone value</dt>
            <dd>{{ formatComboAmount(regularTotal) }}</dd>
          </div>
          <div v-else>
            <dt>Combo price</dt>
            <dd>{{ comboUnit !== null ? formatComboAmount(comboUnit) : '—' }}</dd>
          </div>

          <div v-if="discountTotal !== null" class="save">
            <dt>Total savings</dt>
            <dd>− {{ formatComboAmount(discountTotal) }}</dd>
          </div>

          <div>
            <dt>Quantity</dt>
            <dd>
              <span class="qty">
                <button type="button" aria-label="Decrease quantity" :disabled="quantity <= 1 || adding || saved" @click="changeQuantity(-1)">−</button>
                <span class="qty-value">{{ quantity }}</span>
                <button type="button" aria-label="Increase quantity" :disabled="quantity >= maxQuantity || adding || saved" @click="changeQuantity(1)">+</button>
              </span>
            </dd>
          </div>

          <div class="grand">
            <dt>Configured combo total</dt>
            <dd>{{ totalAmount !== null ? formatComboAmount(totalAmount) : '—' }}</dd>
          </div>
        </dl>

        <p class="stock-note">{{ maxQuantity }} combo{{ maxQuantity === 1 ? '' : 's' }} available</p>

        <p v-if="pending" class="muted">Checking availability…</p>
        <p v-else-if="unavailable" class="summary-warning" role="alert">
          One or more selections are no longer available. Go back and change them.
        </p>
        <p v-else-if="!offer.cart_enabled" class="summary-warning">
          Ordering is currently unavailable for this combo.
        </p>

        <div class="total-actions">
          <button type="button" class="btn primary" :disabled="editLine ? !canSave : !canCheckout" @click="editLine ? saveToCart() : checkout()">
            {{ editLine ? 'Save configuration' : adding ? 'Please wait…' : 'Checkout' }}
          </button>

          <button v-if="!editLine" type="button" class="btn" :disabled="!canSave" @click="saveToCart()">
            {{ saved ? 'Added to cart' : adding ? 'Adding…' : 'Add to Cart' }}
          </button>
        </div>

        <p v-if="cartError" class="summary-warning" role="alert">{{ cartError }}</p>
        <p v-if="saved && !editLine" class="summary-success" role="status">
          Combo added to your cart. <RouterLink to="/cart">View cart</RouterLink>
        </p>

        <button type="button" class="link back-link" :disabled="adding" @click="edit(components[components.length - 1])">
          ← Back to products
        </button>
      </aside>
    </section>

    <!-- Product step: the real product page -->
    <ProductDetails
      v-else-if="current"
      :key="current.id"
      :combo-product="current"
      :combo-variant-id="displayVariant?.id"
      :combo-quantity="maxQuantity"
    >
      <template #combo-wishlist>
        <ComboWishlistButton v-if="!editLine" :offer="offer" detail />
      </template>
      <template #combo-price>
        <ComboVariantPicker
          v-if="current.variants.length > 1"
          :variants="current.variants"
          :selected="variant?.id"
          :pending="pending || adding"
          @select="chooseVariant"
        />

        <div class="wizard-price" aria-live="polite">
          <span class="price-label">Standalone price</span>
          <strong v-if="stepPrice !== null" class="price-amount">{{ formatComboAmount(stepPrice) }}</strong>
          <del v-if="stepPrice !== null && stepRegular !== null && stepPrice < stepRegular">{{ formatComboAmount(stepRegular) }}</del>
          <span v-if="stepPrice === null" class="price-status">Select an option to see its price</span>

          <p v-if="comboUnit !== null" class="price-combo">
            Get {{ components.length === 2 ? 'both products' : `all ${components.length} products` }}
            <strong>{{ response.complete ? 'for ' : 'from ' }}{{ formatComboAmount(comboUnit) }}</strong> with this Combo Offer.
          </p>

          <span v-if="pending" class="price-status">Checking availability…</span>
        </div>
      </template>

      <template #combo-actions>
        <div class="wizard-actions">
          <button v-if="previousStep" type="button" class="btn" :disabled="adding" @click="edit(previousStep)">
            Previous
          </button>

          <button
            type="button"
            class="btn primary"
            :disabled="pending || !!failure || !variant?.in_stock"
            @click="confirmStep"
          >
            {{ lastStep ? 'Next: Review Combo' : 'Next Product' }}
          </button>
        </div>
      </template>
    </ProductDetails>

    <div v-else-if="pending && !failure" class="wizard-loading" role="status">
      Loading combo…
    </div>

  </section>
</template>

<style scoped>
.summary-title-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.combo-wizard { display: grid; gap: 12px; color: var(--color-text); }
.wizard-progress, .wizard-summary, .wizard-notice, .wizard-loading { width: min(var(--container-store, 1440px), 94%); margin-inline: auto; box-sizing: border-box; }
.muted { margin: 0; color: var(--color-text-muted); font-size: 13px; }
button:disabled { cursor: not-allowed; opacity: .5; }

/* ---------- Buttons ---------- */
.btn { display: inline-flex; align-items: center; justify-content: center; min-height: 46px; padding: 0 20px; background: var(--color-surface); color: var(--color-text); border: 1px solid var(--color-border); border-radius: var(--radius-md); font: 700 14px/1 var(--font-family-base); white-space: nowrap; cursor: pointer; transition: border-color .15s ease, color .15s ease, background .15s ease; }
.btn:hover:not(:disabled) { border-color: var(--color-primary); color: var(--color-primary); }
.btn.primary { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-on-primary); }
.btn.primary:hover:not(:disabled) { background: var(--color-primary-hover); border-color: var(--color-primary-hover); color: var(--color-on-primary); }
.link { padding: 0; background: none; border: 0; color: var(--color-primary); font: 600 13px/1.4 var(--font-family-base); cursor: pointer; }
.link:hover:not(:disabled) { text-decoration: underline; }
.btn:focus-visible, .link:focus-visible, .step-button:focus-visible, .qty button:focus-visible { outline: 2px solid var(--color-focus-outline); outline-offset: 2px; }

/* ---------- Stepper ---------- */
.wizard-progress {
  scroll-margin-top: 120px; padding: 12px 16px; background: var(--color-surface); border: 1px solid var(--color-border-soft); border-radius: 14px; box-shadow: var(--shadow-sm); }
.wizard-progress:focus { outline: none; }
.wizard-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.wizard-eyebrow { margin: 0 0 4px; color: var(--color-primary); font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
.wizard-title { margin: 0; font-family: var(--font-family-display); font-size: clamp(18px, 2vw, 22px); font-weight: 700; line-height: 1.3; overflow-wrap: anywhere; }
.wizard-count { margin: 0; padding: 5px 12px; background: var(--color-surface-muted); color: var(--color-text-muted); border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; }

.wizard-steps { display: flex; margin: 0; padding: 0; list-style: none; }
.wizard-step { position: relative; flex: 1 1 0; min-width: 0; }
.wizard-step + .wizard-step::before { content: ''; position: absolute; top: 17px; right: 50%; width: 100%; height: 2px; border-radius: 2px; background: var(--color-border); }
.wizard-step.line-done::before { background: var(--color-primary); }

.step-button { position: relative; z-index: 1; display: grid; justify-items: center; gap: 8px; width: 100%; padding: 0 6px; background: none; border: 0; color: var(--color-text-muted); font: inherit; cursor: pointer; }
.step-button:disabled { cursor: default; opacity: 1; }
.step-node { display: grid; place-items: center; width: 36px; height: 36px; box-sizing: border-box; background: var(--color-surface); color: var(--color-text-muted); border: 2px solid var(--color-border); border-radius: 50%; font-size: 14px; font-weight: 700; transition: background .15s ease, border-color .15s ease, box-shadow .15s ease; }
.step-node svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; }
.wizard-step.done .step-node { background: var(--color-primary); border-color: var(--color-primary); color: var(--color-on-primary); }
.wizard-step.current .step-node { border-color: var(--color-primary); color: var(--color-primary); box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-primary) 16%, transparent); }

.step-label { display: -webkit-box; max-width: 180px; overflow: hidden; font-size: 13px; font-weight: 600; line-height: 1.35; text-align: center; overflow-wrap: anywhere; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
.wizard-step.done .step-label { color: var(--color-text); }
.wizard-step.current .step-label { color: var(--color-primary); font-weight: 700; }
@media (hover: hover) {
  .wizard-step.done .step-button:hover .step-label { color: var(--color-primary); text-decoration: underline; }
}

/* ---------- Notices / loading ---------- */
.wizard-notice { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; padding: 11px 14px; background: color-mix(in srgb, var(--color-primary) 7%, var(--color-surface)); border: 1px solid var(--color-border); border-left: 3px solid var(--color-primary); border-radius: var(--radius-md); font-size: 13px; line-height: 1.5; }
.wizard-notice.error { background: #fef2f2; border-color: #fecaca; border-left-color: #b42318; color: #b42318; }
.wizard-notice.error .link { color: inherit; }
.wizard-loading { padding: 50px 20px; text-align: center; background: var(--color-surface); border: 1px solid var(--color-border-soft); border-radius: 14px; color: var(--color-text-muted); }

/* ---------- Product step: price and actions ---------- */
.wizard-price { display: grid; gap: 6px; margin: 18px 0 10px; padding: 16px 18px; background: color-mix(in srgb, var(--color-primary) 5%, var(--color-surface)); border: 1px solid var(--color-border); border-radius: 12px; }
.price-label { color: var(--color-text-muted); font-size: 12px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.price-amount { font-size: clamp(24px, 3vw, 30px); font-weight: 800; line-height: 1.2; color: var(--color-text); font-variant-numeric: tabular-nums; }
.price-combo { margin: 0; color: var(--color-text-muted); font-size: 12px; line-height: 1.55; }
.price-combo strong { color: var(--color-primary); font-weight: 700; font-variant-numeric: tabular-nums; }
.price-status { color: var(--color-text-muted); font-size: 12px; }

.wizard-actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-top: 20px; }

/* ---------- Summary ---------- */
.wizard-summary { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(280px, .8fr); gap: 24px; align-items: start; padding: 28px; background: var(--color-surface); border: 1px solid var(--color-border-soft); border-radius: 14px; box-shadow: var(--shadow-sm); }
.summary-main { min-width: 0; }
.summary-title { margin: 0 0 4px; font-family: var(--font-family-display); font-size: 22px; font-weight: 700; }

.summary-items { display: grid; gap: 12px; margin: 20px 0 0; padding: 0; list-style: none; }
.summary-item { display: grid; grid-template-columns: 88px minmax(0, 1fr) auto; gap: 16px; align-items: start; padding: 14px; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 12px; }
.summary-thumb { display: grid; place-items: center; width: 88px; height: 88px; overflow: hidden; background: #fff; border: 1px solid var(--color-border-soft); border-radius: 10px; color: var(--color-primary); font-family: var(--font-family-display); font-size: 24px; font-weight: 700; }
.summary-thumb img { width: 100%; height: 100%; box-sizing: border-box; padding: 6px; object-fit: contain; }
.summary-info { display: grid; gap: 4px; min-width: 0; }
.summary-index { color: var(--color-primary); font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
.summary-info strong { font-size: 15px; line-height: 1.4; overflow-wrap: anywhere; }
.summary-specs { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 6px 0 0; font-size: 12px; }
.summary-specs > div { display: flex; gap: 5px; min-width: 0; }
.summary-specs dt { color: var(--color-text-muted); }
.summary-specs dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }

.summary-side { display: grid; justify-items: end; gap: 8px; }
.summary-price { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }

.summary-total { position: sticky; top: 20px; padding: 20px; background: var(--color-surface-muted); border: 1px solid var(--color-border-soft); border-radius: 12px; }
.summary-total h3 { margin: 0; font-family: var(--font-family-display); font-size: 16px; font-weight: 700; }
.total-rows { margin: 12px 0 0; }
.total-rows > div { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 0; border-bottom: 1px solid var(--color-border); font-size: 14px; }
.total-rows dt { color: var(--color-text-muted); }
.total-rows dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
.total-rows .save dd { color: var(--color-success, #16845b); }
.total-rows .grand { padding-top: 14px; border-bottom: 0; }
.total-rows .grand dt { color: var(--color-text); font-weight: 700; }
.total-rows .grand dd { font-size: 24px; font-weight: 800; color: var(--color-primary); }

.qty { display: inline-flex; align-items: center; overflow: hidden; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 8px; }
.qty button { width: 36px; height: 36px; background: var(--color-surface-muted); color: var(--color-text); border: 0; font-size: 18px; cursor: pointer; transition: background .15s ease; }
.qty button:hover:not(:disabled) { background: color-mix(in srgb, var(--color-primary) 10%, var(--color-surface)); }
.qty-value { min-width: 40px; text-align: center; font-size: 14px; font-weight: 600; }

.stock-note { margin: 2px 0 12px; color: var(--color-text-muted); font-size: 12px; }
.total-actions { display: grid; gap: 10px; margin-top: 14px; }
.summary-warning { margin: 12px 0 0; padding: 9px 12px; background: #fef2f2; color: #b42318; border-radius: 8px; font-size: 13px; line-height: 1.5; }
.summary-success { margin: 12px 0 0; padding: 9px 12px; background: var(--color-success-bg, #e9f8f0); color: var(--color-success, #176c49); border-radius: 8px; font-size: 13px; }
.summary-success a { color: inherit; font-weight: 700; }
.back-link { display: block; margin: 16px auto 0; text-align: center; }

/* ---------- Responsive ---------- */
@media (max-width: 900px) {
  .wizard-summary { grid-template-columns: minmax(0, 1fr); padding: 18px; }
  .summary-total { position: static; }
}

@media (max-width: 560px) {
  .wizard-progress { padding: 16px 14px 18px; }
  .wizard-heading { flex-direction: column; align-items: flex-start; margin-bottom: 18px; }
  .wizard-step + .wizard-step::before { top: 14px; }
  .step-node { width: 30px; height: 30px; font-size: 13px; }
  .step-button { padding: 0 3px; }
  .step-label { font-size: 11px; }
  .summary-item { grid-template-columns: 64px minmax(0, 1fr); gap: 12px; }
  .summary-side { grid-column: 2; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .summary-thumb { width: 64px; height: 64px; }
}

@media (prefers-reduced-motion: reduce) {
  .step-node, .btn, .qty button { transition: none; }
}
</style>