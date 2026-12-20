<script setup>
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ComboConfigurator from '@/components/combo/ComboConfigurator.vue'
import NotFound from './NotFound.vue'
import SimilarOffers from '@/components/combo/SimilarOffers.vue'
import { cartMode, comboCartRequest } from '@/services/comboCart'
import { getCombo, comboImageUrl } from '@/services/comboCatalogue'
import { comboPrice } from '@/utils/comboCatalogue'
import { metaComboItem, trackMetaCommerce } from '@/services/analytics'
import { setPageMeta } from '@/composables/usePageMeta'

const route = useRoute()
const offer = ref(null)
const state = ref('loading')
const retry = ref(0)
const editLine = ref(null)
const editMode = computed(() => cartMode(route.query.guest === '1'))
const problem = ref('')
let viewedOffer

watch([() => route.params.slug, () => route.query.edit, retry], async ([slug, editKey], _old, cleanup) => {
  if (route.name !== 'combo-detail') return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  state.value = 'loading'
  editLine.value = null
  problem.value = ''
  try {
    const data = await getCombo(slug, controller.signal)
    if (controller.signal.aborted) return
    if (editKey && data.cart_enabled) {
      const cart = await comboCartRequest('get', { mode: editMode.value, signal: controller.signal })
      const line = cart.lines.find(entry => entry.key === editKey && entry.slug === slug)
      if (!line) {
        problem.value = 'This combo cart line could not be found.'
        throw new Error(problem.value)
      }
      editLine.value = line
    }
    if (controller.signal.aborted) return
    offer.value = data
    state.value = 'ready'
    if (!editKey && viewedOffer !== data.reference) {
      viewedOffer = data.reference
      const displayedPrice = data.available ? data.available_from_price : data.minimum_configured_price
      trackMetaCommerce('ViewContent', [metaComboItem(data, 1, displayedPrice)])
    }
    setPageMeta({
      title: data.name + ' | South West Combo Offers',
      description: data.description?.replace(/\s+/g, ' ').trim().slice(0, 160) || 'Discover the products included in this South West combo.',
      path: route.path, index: false, image: comboImageUrl(data.cover_image) || undefined
    })
  } catch (error) {
    if (controller.signal.aborted) return
    state.value = error.response?.status === 404 ? 'unavailable' : 'error'
  }
}, { immediate: true })
</script>


<template>
  <NotFound v-if="state === 'unavailable'" />

  <main v-else class="combo-product-page">
    <nav class="breadcrumbs">
      <RouterLink to="/">Home</RouterLink>
      <span>/</span>
      <RouterLink :to="{ name: 'combo-listing' }">
        Combo Offers
      </RouterLink>
      <span v-if="offer">/</span>
      <span v-if="offer">{{ offer.name }}</span>
    </nav>

    <p v-if="state === 'loading'" role="status" class="state-message">
      Loading product details...
    </p>

    <div v-else-if="state === 'error'" role="alert" class="state-message">
      <p>{{ problem || 'Unable to load this combo.' }}</p>
      <button @click="retry++">Try again</button>
    </div>

    <ComboConfigurator v-else :key="offer.slug + (editLine?.key || '')"
      :offer="offer" :edit-line="editLine" :edit-mode="editMode" />

    <SimilarOffers
      v-if="state === 'ready' && offer && !editLine"
      :slug="offer.slug"
    />
  </main>
</template>



<style scoped>
.combo-product-page {
  padding: 28px 0 0;
  min-height: 100vh;
  color: var(--color-text);
  background: transparent;
}
.breadcrumbs, .state-message { width: min(var(--container-store, 1440px), 94%); margin-inline: auto; }
.breadcrumbs { display: flex; flex-wrap: wrap; gap: .65rem; margin-bottom: 1rem; font-size: 13px; color: var(--color-text-muted); }
.breadcrumbs a { color: inherit; text-decoration: none; }
.breadcrumbs a:hover { color: var(--color-primary); }
@media (max-width: 650px) { .combo-product-page { padding-top: 18px; } }
</style>
