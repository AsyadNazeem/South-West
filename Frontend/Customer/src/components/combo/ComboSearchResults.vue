<script setup>
import { ref, watch, onBeforeUnmount } from 'vue'
import api from '@/services/api'
import ComboOfferCard from '@/components/combo/ComboOfferCard.vue'

const props = defineProps({
  query: { type: String, required: true }
})

const offers = ref([])
const loading = ref(false)
const error = ref(false)
const hasMore = ref(false)
const page = ref(1)

let controller
let sequence = 0

async function load(reset = false) {
  if (!reset && loading.value) return

  const requestId = ++sequence

  controller?.abort()
  controller = new AbortController()

  if (reset) {
    offers.value = []
    page.value = 1
    hasMore.value = false
  }

  error.value = false
  loading.value = true

  const nextPage = reset ? 1 : page.value + 1

  try {
    const response = await api.get('/store/combo-offers', {
      params: {
        search: props.query.trim().slice(0, 100),
        page: nextPage
      },
      signal: controller.signal,
      quiet: true
    })

    if (requestId !== sequence) return

    const data = response.data

    if (!Array.isArray(data?.data)) {
      throw new Error('Invalid combo search response')
    }

    const merged = reset
      ? data.data
      : [...offers.value, ...data.data]

    offers.value = [...new Map(
      merged.map(offer => [offer.slug, offer])
    ).values()]

    page.value = nextPage
    hasMore.value = data.has_more === true
  } catch (err) {
    if (requestId !== sequence) return

    if (err.response?.status !== 404) {
      error.value = true
    }
  } finally {
    if (requestId === sequence) {
      loading.value = false
    }
  }
}

watch(() => props.query, () => load(true), {
  immediate: true
})

onBeforeUnmount(() => {
  sequence++
  controller?.abort()
})
</script>

<template>
  <section
    v-if="offers.length || loading || error"
    class="combo-search-results"
    aria-label="Matching combo offers"
  >
    <div class="combo-search-heading">
      <h2>Matching Combo Offers</h2>
      <RouterLink to="/combo-offers">
        View all combos
      </RouterLink>
    </div>

    <p class="combo-search-note">
      Product filters below apply to individual products only.
    </p>

    <div v-if="offers.length" class="combo-search-grid">
      <ComboOfferCard
        v-for="offer in offers"
        :key="offer.slug"
        :offer="offer"
      />
    </div>

    <p v-if="loading" role="status">
      Loading combo offers...
    </p>

    <div v-if="error" role="alert">
      <p>Unable to load combo offers.</p>
      <button
        type="button"
        @click="load(!offers.length)"
      >
        Try again
      </button>
    </div>

    <button
      v-else-if="hasMore && !loading"
      type="button"
      @click="load(false)"
    >
      Load more combo offers
    </button>
  </section>
</template>

<style scoped>
.combo-search-results {
  min-width: 0;
  margin-bottom: 24px;
  padding-bottom: 24px;
  border-bottom: 1px solid var(--color-border-soft);
}

.combo-search-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.combo-search-heading h2 {
  margin: 0;
  font-size: clamp(17px, 2vw, 22px);
}

.combo-search-heading a {
  color: var(--color-primary);
  font-size: 13px;
  font-weight: 600;
}

.combo-search-note {
  margin: 8px 0 14px;
  color: var(--color-text-muted);
  font-size: 12px;
}

.combo-search-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

button {
  display: block;
  margin: 16px auto 0;
  padding: 10px 18px;
  border: 1px solid var(--color-primary);
  border-radius: 8px;
  color: var(--color-primary);
  background: var(--color-surface);
  cursor: pointer;
  font-weight: 600;
}

@media (max-width: 1100px) {
  .combo-search-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 700px) {
  .combo-search-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
}
</style>
