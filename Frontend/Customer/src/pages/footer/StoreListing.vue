<script setup>
import DiscoveryFallback from '@/components/products/DiscoveryFallback.vue'
import { discoveryFor, discardDiscovery, confirmedCollectionAbsence, rememberDiscovery } from '@/utils/discoverySnapshot'
import { productPathFor } from '@/utils/productSeo.js'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { parseShopPage, SHOP_PAGE_SIZE, shopPath, numberedShopPages, hasShopFilters, campaignKeys } from '@/utils/shopPagination.js'
import { setPageMeta } from '@/composables/usePageMeta'
import { useRouter, useRoute } from 'vue-router'
import { listingContent } from '@/router/listingContent.js'
import api from '@/services/api'
import ProductGrid from '@/components/products/ProductGrid.vue'
import ProductSort from '@/components/products/ProductSort.vue'
import { analyticsItem, trackEvent } from '@/services/analytics'
import { itemListSchema, setStructuredData } from '@/utils/structuredData'

const route = useRoute()
const router = useRouter()
const page = computed(() => parseShopPage(route.params.page || 1))
const numbered = computed(() => !isOffers.value && !hasShopFilters(route.query))
const snapshot = ref(discoveryFor(route))
const products = ref([])
const categories = ref([])
const loading = ref(true)
const loadingMore = ref(false)
const error = ref('')
const sortBy = computed({
  get: () => ['name_asc','price_asc','price_desc'].includes(route.query.sort) ? route.query.sort : 'relevance',
  set: value => {
    const query = {...route.query}
    if (value === 'relevance') delete query.sort
    else query.sort = value
    router.push({path:isOffers.value ? '/offers' : '/shop',query})
  },
})

const totalPages = ref(1)
const hasMore = ref(false)
const nextCursor = ref(null)
const shuffleSeed = ref(null)
let latestLoadId = 0

const selectedCategoryId = computed(() => {
  const value = Number(route.query.category)
  return Number.isInteger(value) && value > 0 ? value : null
})

const selectedBrandId = computed(() => {
  const value = Number(route.query.brand)
  return Number.isInteger(value) && value > 0 ? value : null
})

function getCategoryIds(parentId) {
  const ids = new Set([Number(parentId)])
  let changed = true

  while (changed) {
    changed = false

    function visit(items) {
      for (const item of items || []) {
        if (
          item.parent_id != null &&
          ids.has(Number(item.parent_id)) &&
          !ids.has(Number(item.id))
        ) {
          ids.add(Number(item.id))
          changed = true
        }

        visit(item.children)
      }
    }

    visit(categories.value)
  }

  return ids
}

const isOffers = computed(() => route.path === '/offers')
const content = computed(() => listingContent[
  isOffers.value ? '/offers' : '/shop'
])
const title = computed(() => content.value.heading)
const description = computed(() => content.value.description)

const visibleProducts = computed(() => products.value)


function updateItemListSchema() {
  const seen = new Set()
  const entries = products.value.flatMap(product => {
    const path = productPathFor(product)
    const id = String(product?.public_id || '')
    if (!path || !id || seen.has(id)) return []
    seen.add(id)
    return [{
      name: product.item_name || product.name || product.product_name || '',
      path,
    }]
  })
  const schema = itemListSchema(entries)
  setStructuredData('item-list', schema)
  return schema
}

function listingRequestKey() {
  const query = Object.keys(route.query)
    .filter(key => !campaignKeys.includes(key))
    .sort()
    .map(key => [key, route.query[key]])

  return JSON.stringify([route.path, query])
}

async function loadProducts(reset = true) {
  const requestId = reset ? ++latestLoadId : latestLoadId
  const requestKey = listingRequestKey()
  if (reset) {
    snapshot.value = discoveryFor(route)
    products.value = []
    nextCursor.value = null
    shuffleSeed.value = null
    hasMore.value = false
    loading.value = true
    loadingMore.value = false
    error.value = ''
    setStructuredData('item-list', snapshot.value?.schema)
  } else {
    if (loading.value || loadingMore.value || !hasMore.value) return
    loadingMore.value = true
  }

  try {
    const params = {
      paginate: 1,
      limit: SHOP_PAGE_SIZE,
      sort: sortBy.value,
    }

    if (numbered.value) {
      if (!page.value) {
        setPageMeta({ title:'Page not found | South West', path:route.path, canonicalPath:null, index:false })
        throw new Error('Invalid Shop page.')
      }
      params.catalogPage = page.value
    } else {
      params.order = 'stable'
    }
    if (shuffleSeed.value) params.seed = shuffleSeed.value
    if (!reset && nextCursor.value) params.cursor = nextCursor.value

    if (selectedCategoryId.value !== null) {
      params.categoryIds = [...getCategoryIds(
        selectedCategoryId.value
      )].join(',')
    }

    if (selectedBrandId.value !== null) {
      params.brandIds = String(selectedBrandId.value)
    }

    if (isOffers.value) params.offers = 1

    const response = await api.get('/store/products', { params })
    if (requestId !== latestLoadId || requestKey !== listingRequestKey()) return
    const payload = response.data
    const list = Array.isArray(payload?.data) ? payload.data : null

    if (payload?.success !== true || !list || typeof payload?.pagination?.hasMore !== 'boolean' ||
        list.some(row => !productPathFor(row))) {
      throw new Error('Unexpected paginated product API response.')
    }

    if (numbered.value) {
      const pagination = payload.pagination
      const current = page.value
      const count = parseShopPage(pagination.totalPages)

      const confirmedOutOfRange =
        current > 1 &&
        list.length === 0 &&
        !Object.prototype.hasOwnProperty.call(pagination, 'totalPages') &&
        pagination.hasMore === false &&
        pagination.nextCursor === null

      const validNumberedPage =
        count !== null &&
        current <= count &&
        pagination.nextCursor === null &&
        pagination.hasMore === (current < count) &&
        list.length <= SHOP_PAGE_SIZE &&
        (current < count ? list.length === SHOP_PAGE_SIZE : true) &&
        (list.length > 0 || (current === 1 && count === 1))

      if (!confirmedOutOfRange && !validNumberedPage) {
        throw new Error('Inconsistent numbered Shop pagination response.')
      }
    }

    const mappedProducts = list.map(product => {
      const discountedPrice = Number(
        product.price ?? product.selling_price
      ) || 0

      const discount = Number(product.discount_amount) || 0

      return {
        ...product,
        price: discountedPrice,
        compare_at_price: Number(
          product.compare_at_price ??
          product.original_price ??
          product.mrp ??
          (discount > 0 ? discountedPrice + discount : 0)
        ) || 0,
      }
    })

    if (numbered.value && page.value > 1 && !list.length) {
      discardDiscovery(route.path)
      snapshot.value = null
      setPageMeta({ title:'Page not found | South West', path:route.path, canonicalPath:null, index:false })
      throw new Error('This Shop page is no longer available.')
    }
    if (reset) {
      snapshot.value = null
      products.value = mappedProducts
      trackEvent('view_item_list', {
        item_list_name: isOffers.value ? 'Special Offers' : 'All Products',
        items: mappedProducts.map(product => analyticsItem(product)),
      })
    } else {
      const existingIds = new Set(
        products.value.map(product => String(product.public_id || product.id))
      )

      products.value.push(...mappedProducts.filter(product => {
        const id = String(product.public_id || product.id || '')
        if (!id || existingIds.has(id)) return false
        existingIds.add(id)
        return true
      }))
    }

    const schema = updateItemListSchema()
    if (reset && !hasShopFilters(route.query)) {
      const links = mappedProducts.map(row => ({href:productPathFor(row), label:row.item_name || row.name, group:'Products'}))
      if (numbered.value) {
        const current = page.value
        if (current > 1) links.push({href:shopPath(current - 1), label:'Previous page', group:'Shop pagination', rel:'prev'})
        for (const n of numberedShopPages(current, payload.pagination.totalPages ?? current)) {
          links.push({href:shopPath(n), label:String(n), group:'Shop pagination', current:n === current ? 'page' : undefined})
        }
        if (payload.pagination.hasMore && parseShopPage(current + 1)) {
          links.push({href:shopPath(current + 1), label:'Next page', group:'Shop pagination', rel:'next'})
        }
      }
      rememberDiscovery(route, page.value > 1 ? title.value + ' – Page ' + page.value : title.value, links, schema)
    }

    shuffleSeed.value = payload.pagination.seed
    nextCursor.value = payload.pagination.nextCursor
    totalPages.value = payload.pagination.totalPages ?? page.value
    hasMore.value = Boolean(payload.pagination.hasMore)
  } catch (err) {
    if (requestId === latestLoadId && requestKey === listingRequestKey()) {
      if (numbered.value && page.value > 1 && confirmedCollectionAbsence(err)) {
        discardDiscovery(route.path)
        snapshot.value = null
        setPageMeta({ title:'Page not found | South West', canonicalPath:null, index:false })
      }
      error.value = err.response?.data?.message ||
        err.message ||
        'Please try again later.'
    }
  } finally {
    if (requestId === latestLoadId && requestKey === listingRequestKey()) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

async function loadCategories() {
  try {
    const response = await api.get('/store/categories')
    const payload = response.data

    categories.value = Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload) ? payload : []
  } catch {
    categories.value = []
  }
}

watch(
  listingRequestKey,
  () => {
    if (route.params.page && !numbered.value) { router.replace({path:'/shop', query:route.query}); return }
    loadProducts(true)
  }
)

onMounted(async () => {
  const initial = latestLoadId
  await loadCategories()
  if (initial === latestLoadId) await loadProducts(true)
})

onBeforeUnmount(() => {
  latestLoadId++
  setStructuredData('item-list', null)
})
</script>

<template>
  <main class="store-page" :class="{ 'is-shop': !isOffers }">
    <div class="store-container">
      <nav class="store-breadcrumb" aria-label="Breadcrumb">
        <RouterLink to="/">Home</RouterLink>
        <span>/</span>
        <span>{{ title }}</span>
      </nav>

      <header class="store-heading">
        <div>
          <p class="store-eyebrow">{{ content.eyebrow }}</p>
          <h1>{{ snapshot?.heading || title }}</h1>
          <p>{{ snapshot?.description || description }}</p>
        </div>
        <RouterLink v-if="isOffers" to="/shop" class="store-text-link">
          View all products
        </RouterLink>
      </header>

      <div class="store-toolbar">
        <span>{{ loading ? 'Loading products...' : `${visibleProducts.length} products` }}</span>
        <ProductSort v-model:sort-by="sortBy" />
      </div>

      <DiscoveryFallback v-if="snapshot" :snapshot="snapshot" :retry="Boolean(error)" @retry="loadProducts(true)" />
      <ProductGrid v-else
        :products="visibleProducts"
        :loading="loading"
        :error="error"
      />

      <nav v-if="numbered && !loading && !error" aria-label="Shop pagination" class="load-more-container">
        <RouterLink v-if="page > 1" :to="shopPath(page-1)" rel="prev">Previous page</RouterLink>
        <RouterLink v-for="n in numberedShopPages(page, totalPages)" :key="n" :to="shopPath(n)"
          :aria-label="'Page ' + n" :aria-current="n === page ? 'page' : undefined">{{ n }}</RouterLink>
        <RouterLink v-if="hasMore" :to="shopPath(page+1)" rel="next">Next page</RouterLink>

        <p class="pagination-status">
          Page {{ page }} of {{ totalPages }}
        </p>
      </nav>
      <div v-else-if="hasMore && !loading" class="load-more-container">
        <button
          class="load-more-button"
          type="button"
          :disabled="loadingMore"
          @click="loadProducts(false)"
        >
          {{ loadingMore ? 'Loading...' : 'Load More' }}
        </button>
      </div>

      <button
        v-if="error && !snapshot"
        class="retry-button"
        type="button"
        @click="loadProducts(products.length === 0)"
      >
        Try again
      </button>
    </div>
  </main>
</template>

<style scoped>
.store-page {
  min-height: 55vh;
  padding: 28px 0 64px;
  background: var(--color-background, #f8f9fb);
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

</style>
