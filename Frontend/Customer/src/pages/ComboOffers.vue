<script setup>
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ComboOfferCard from '@/components/combo/ComboOfferCard.vue'
import NotFound from './NotFound.vue'
import { listCombos } from '@/services/comboCatalogue'
import { comboListingQuery } from '@/utils/comboCatalogue'
import { setPageMeta } from '@/composables/usePageMeta'

const route = useRoute()
const router = useRouter()
const query = computed(() => comboListingQuery(route.query))
const key = computed(() => JSON.stringify(query.value))
const search = ref('')
const offers = ref([])
const hasMore = ref(false)
const state = ref('loading')
const retry = ref(0)

watch([key, retry], async (_value, _previous, cleanup) => {
  if (route.name !== 'combo-listing') return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  state.value = 'loading'
  search.value = query.value.search
  try {
    const response = await listCombos(query.value, controller.signal)
    if (controller.signal.aborted) return
    offers.value = response.data
    hasMore.value = response.has_more
    state.value = 'ready'
    setPageMeta({
      title: 'Combo Offers | South West Sri Lanka',
      description: 'Browse South West Combo Offers and discover products available together.',
      path: '/combo-offers', index: false
    })
  } catch (error) {
    if (controller.signal.aborted) return
    state.value = error.response?.status === 404 ? 'unavailable' : 'error'
  }
}, { immediate: true })

function update({ search: term = query.value.search, sort = query.value.sort, page = 1 } = {}) {
  router.push({
    name: 'combo-listing',
    query: { ...(term.trim() ? { q: term.trim() } : {}), ...(sort !== 'newest' ? { sort } : {}), ...(page > 1 ? { p: page } : {}) }
  })
}
</script>

<template>
  <NotFound v-if="state === 'unavailable'" />
  <main v-else class="combo-page">
    <h1>Combo Offers</h1>
    <form class="combo-filters" role="search" @submit.prevent="update({ search })">
      <label>Search combo offers <input v-model="search" type="search" maxlength="100" /></label>
      <button type="submit">Search</button>
      <label>Sort by
        <select :value="query.sort" @change="update({ sort: $event.target.value })">
          <option value="newest">Newest</option>
          <option value="price-asc">Price low to high</option>
          <option value="price-desc">Price high to low</option>
        </select>
      </label>
    </form>
    <p v-if="state === 'loading'" role="status">Loading combo offers…</p>
    <div v-else-if="state === 'error'" role="alert">
      <p>Combo offers could not be loaded.</p><button type="button" @click="retry++">Try again</button>
    </div>
    <template v-else>
      <p v-if="!offers.length" role="status">No combo offers found.</p>
      <div v-else class="combo-grid">
        <ComboOfferCard v-for="offer in offers" :key="offer.slug" :offer="offer" />
      </div>
      <nav v-if="query.page > 1 || hasMore" class="combo-filters combo-pagination" aria-label="Combo offer pages">
        <button type="button" :disabled="query.page === 1" @click="update({ page: query.page - 1 })">Previous</button>
        <span>Page {{ query.page }}</span>
        <button type="button" :disabled="!hasMore" @click="update({ page: query.page + 1 })">Next</button>
      </nav>
    </template>
  </main>
</template>

<style scoped>
.combo-page { width: min(100%, 1440px); min-height: 55vh; margin-inline: auto; padding: 1.25rem clamp(.75rem, 4vw, 3rem) 3rem; box-sizing: border-box; }
.combo-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 1rem; }
.combo-filters { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; margin-block: 1rem; }
label { display: inline-flex; align-items: center; flex-wrap: wrap; gap: .4rem; }
input, select, button { min-height: 2.5rem; max-width: 100%; padding: .35rem .65rem; border: 1px solid #cbd5e1; border-radius: 6px; background: white; }
button { cursor: pointer; }
.combo-pagination { justify-content: center; }
@media (max-width: 1100px) { .combo-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
@media (max-width: 850px) { .combo-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 600px) { .combo-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .65rem; } }
</style>
