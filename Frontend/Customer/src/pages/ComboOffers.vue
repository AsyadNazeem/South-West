<script setup>
import { trackSearch } from '@/services/analytics'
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
const offers = ref([])
const hasMore = ref(false)
const state = ref('loading')
const retry = ref(0)
let lastSearch = ''

watch([key, retry], async (_value, _previous, cleanup) => {
  if (route.name !== 'combo-listing') return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  state.value = 'loading'
  try {
    const response = await listCombos(query.value, controller.signal)
    if (controller.signal.aborted) return
    if (lastSearch !== query.value.search) {
      lastSearch = query.value.search
      trackSearch(lastSearch)
    }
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
  <main v-else class="store-page">
    <div class="store-container">

    <nav class="store-breadcrumb" aria-label="Breadcrumb">
      <RouterLink to="/">Home</RouterLink>
      <span>/</span>
      <span>Combo Offers</span>
    </nav>

    <header class="store-heading">
      <div>
        <p class="store-eyebrow">SOUTH WEST STORE</p>
        <h1>Combo Offers</h1>
        <p>Discover exclusive product bundles and enjoy greater savings.</p>
      </div>
      <RouterLink to="/shop" class="store-text-link">
        View all products
      </RouterLink>
    </header>

    <div class="store-toolbar">
      <span>
        {{ state === 'loading'
          ? 'Loading combo offers...'
          : `${offers.length} combo offers on this page` }}
      </span>

      <label class="combo-sort">
        Sort by
        <select :value="query.sort"
          @change="update({ sort: $event.target.value })">
          <option value="newest">Recommended</option>
          <option value="price-asc">Price low to high</option>
          <option value="price-desc">Price high to low</option>
        </select>
      </label>
    </div>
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
    </div>
  </main>
</template>


<style scoped>

.store-page {
  min-height: 55vh;
  padding: 28px 0 64px;
  background: var(--color-background, #f8f9fb);
}
@media (max-width: 640px) {
  .store-page {
    min-height: calc(100svh - 6rem);
  }
}
.store-container {
  width: min(100% - 40px, 1440px);
  margin: 0 auto;
}
.store-breadcrumb {
  display: flex;
  gap: 10px;
  margin-bottom: 28px;
  color: var(--color-text-muted, #777);
  font-size: 13px;
}
.store-breadcrumb a {
  color: inherit;
  text-decoration: none;
}
.store-breadcrumb a:hover,
.store-text-link:hover {
  color: var(--color-primary, #263b63);
}
.store-heading {
  display: flex;
  align-items: end;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 28px;
}
.store-eyebrow {
  margin: 0 0 8px;
  color: var(--color-primary, #263b63);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .14em;
}
.store-heading h1 {
  margin: 0;
  color: var(--color-text, #20242b);
  font-size: clamp(28px, 4vw, 42px);
  font-weight: 750;
}
.store-heading p:not(.store-eyebrow) {
  margin: 9px 0 0;
  color: var(--color-text-muted, #737985);
  line-height: 1.6;
}
.store-text-link {
  color: var(--color-primary, #263b63);
  font-weight: 650;
  text-decoration: none;
  white-space: nowrap;
}
.store-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 22px;
  padding: 14px 0;
  border-top: 1px solid var(--color-border, #e5e7eb);
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  color: var(--color-text-muted, #737985);
  font-size: 13px;
}
@media (max-width: 600px) {
  .store-container { width: min(100% - 28px, 1440px); }
  .store-heading { align-items: flex-start; flex-direction: column; }
  .store-toolbar { align-items: flex-start; flex-direction: column; }
}

nav.load-more-container {
  flex-wrap: wrap;
  gap: .5rem;
}
nav.load-more-container a {
  padding: .5rem;
}
nav.load-more-container [aria-current="page"] {
  font-weight: bold;
  text-decoration: underline;
}
.load-more-container {
  display: flex;
  justify-content: center;
  padding: 28px 0 40px;
}

.load-more-button {
  min-width: 160px;
  padding: 12px 28px;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.load-more-button:hover:not(:disabled) {
  background: var(--color-primary, #263b63);
  color: white;
}

.load-more-button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}


/* Six columns for Shop product listings */
.store-page.is-shop :deep(.product-grid:not(.is-list)) {
  --max-cols: 6;
}


/* Styled Shop pagination */
nav.load-more-container {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 32px 0 40px;
}

nav.load-more-container a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 42px;
  min-height: 42px;
  padding: 8px 14px;
  box-sizing: border-box;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  background: var(--color-surface, #fff);
  color: var(--color-text);
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  transition:
    background .2s,
    color .2s,
    border-color .2s;
}

nav.load-more-container a:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

nav.load-more-container a[aria-current="page"] {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--color-on-primary, #fff);
  font-weight: 700;
  text-decoration: none;
}

nav.load-more-container a:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 3px;
}

nav.load-more-container a[rel="prev"]::before {
  content: "‹";
  margin-right: 8px;
  font-size: 19px;
}

nav.load-more-container a[rel="next"]::after {
  content: "›";
  margin-left: 8px;
  font-size: 19px;
}

.pagination-status {
  flex-basis: 100%;
  margin: 8px 0 0;
  text-align: center;
  color: var(--color-text-muted);
  font-size: 12px;
}

@media (max-width: 600px) {
  nav.load-more-container {
    gap: 6px;
    padding: 24px 0;
  }

  nav.load-more-container a {
    min-width: 36px;
    min-height: 40px;
    padding: 6px 10px;
    font-size: 12px;
  }
}


/* Final storefront polish */
.load-more-button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 10px;
  min-width: 156px;
  min-height: 44px;
  padding: 10px 20px;
  box-sizing: border-box;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-surface);
  color: var(--color-primary);
  font: inherit;
  font-size: 14px;
  font-weight: 650;
  cursor: pointer;
  transition: background .15s, color .15s, border-color .15s;
}
.load-more-button:not(:disabled)::after {
  content: '';
  width: 7px;
  height: 7px;
  margin-top: -3px;
  border-right: 2px solid currentColor;
  border-bottom: 2px solid currentColor;
  transform: rotate(45deg);
}
.load-more-button:hover:not(:disabled) {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--color-on-primary, #fff);
}
.load-more-button:focus-visible {
  outline: 2px solid var(--color-focus-outline, var(--color-primary));
  outline-offset: 3px;
}
.load-more-button:disabled { opacity: .6; cursor: not-allowed; }
@media (prefers-reduced-motion: reduce) {
  .load-more-button { transition: none; }
}



/*
 * Grid view: up to four columns. The column count follows the width the grid
 * actually gets (with or without the filter sidebar), so it works on any
 * screen, including foldables, without viewport breakpoints.
 */
.combo-grid {
  --card-min: 160px;
  --max-cols: 5;
  --grid-gap: var(--space-5);

  display: grid;
  grid-template-columns: repeat(
      auto-fill,
      minmax(
          min(
              100%,
              max(
                  var(--card-min),
                  calc((100% - (var(--max-cols) - 1) * var(--grid-gap)) / var(--max-cols))
              )
          ),
          1fr
      )
  );
  gap: var(--grid-gap);
  margin: 0;
  padding: 0;
  list-style: none;
}

@media (max-width: 860px) {
  .combo-grid {
    --grid-gap: var(--space-4);
  }
}

/* Phones: two columns down to ≈300px wide. Fold cover screens below that get one. */
@media (max-width: 600px) {
  .combo-grid {
    --card-min: 140px;
  }
}

@media (max-width: 420px) {
  .combo-grid {
    --grid-gap: var(--space-3);
  }
}

/* List view: one wide card per row at every screen size */
.combo-grid.is-list {
  --grid-gap: var(--space-4);
  grid-template-columns: minmax(0, 1fr);
}

/* Loading placeholders */
.skeleton-card {
  overflow: hidden;
  border: 1px solid var(--color-border-soft);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}

/* List view: image beside the text, not a full-width square */
.combo-grid.is-list .skeleton-card {
  display: grid;
  grid-template-columns: clamp(110px, 28%, 200px) minmax(0, 1fr);
}

.combo-grid.is-list .skeleton-body {
  align-content: center;
}

.skeleton-image,
.skeleton-line {
  background: var(--color-surface-muted);
  animation: pulse 1.4s ease-in-out infinite;
}

.skeleton-image {
  aspect-ratio: 1 / 1;
}

.skeleton-body {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4) var(--space-4);
}

.skeleton-line {
  height: 10px;
  border-radius: var(--radius-sm);
}

.skeleton-line.short {
  width: 35%;
}

.skeleton-line.price {
  width: 50%;
  height: 12px;
  margin-top: var(--space-2);
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.55;
  }
}

/* Empty and error states span the full grid */
.state {
  grid-column: 1 / -1;
  padding: var(--space-10) var(--space-5);
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  text-align: center;
}

@media (max-width: 600px) {
  .state {
    padding: var(--space-8) var(--space-4);
  }
}

.state-title {
  margin: 0 0 var(--space-1);
  color: var(--color-text);
  font-family: var(--font-family-display);
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-bold);
}

.state-text {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: reduce) {
  .skeleton-image,
  .skeleton-line {
    animation: none;
  }
}


.store-page {
  background: transparent;
}

.combo-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 28px 0 40px;
}

.combo-sort {
  display: flex;
  align-items: center;
  gap: 12px;
}

.combo-sort select {
  appearance: none;
  min-width: 180px;
  min-height: 40px;
  padding: 8px 34px 8px 14px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background-color: var(--color-surface, #fff);
  color: var(--color-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.combo-pagination button,
[role="alert"] button {
  padding: 10px 18px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-surface, #fff);
  color: var(--color-text);
  cursor: pointer;
}

button:disabled {
  opacity: .5;
  cursor: not-allowed;
}

</style>
