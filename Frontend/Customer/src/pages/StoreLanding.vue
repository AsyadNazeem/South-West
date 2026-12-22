<script setup>
import DiscoveryFallback from '@/components/products/DiscoveryFallback.vue'
import { discoveryFor, discardDiscovery, validateLandingResponse, confirmedCollectionAbsence, rememberLanding } from '@/utils/discoverySnapshot'
import {
  ref,
  computed,
  watch,
  onMounted,
  onBeforeUnmount
} from 'vue'
import CategoryNav from '@/layouts/CategoryNav.vue'
import { useRoute, useRouter } from 'vue-router'
import api from '@/services/api'
import ProductGrid from '@/components/products/ProductGrid.vue'
import ProductFilters from '@/components/products/ProductFilters.vue'
import ProductSort from '@/components/products/ProductSort.vue'
import { setPageMeta } from '@/composables/usePageMeta'
import { setStructuredData } from '@/utils/structuredData'
import { landingPath, landingView } from '@/utils/landingPage'
import { numberedShopPages, hasShopFilters, parseShopPage, campaignKeys } from '@/utils/shopPagination'

const route = useRoute()
const router = useRouter()
const emptyOptions = () => ({minPrice:0,maxPrice:0,brands:[],categories:[],warranties:[],colors:[],totalProducts:0})
const filterOptions = ref(emptyOptions())
const filterOptionsLoading = ref(true)
const filterOptionsError = ref('')
const filterDraft = ref({minPrice:0,maxPrice:100000,minRating:0,brands:[],warranties:[],colors:[],inStock:false})
const categoryFilter = ref('')
const viewMode = ref('grid')
const apiFilterKeys = ['sort','minPrice','maxPrice','minRating','brandIds','categoryIds','warrantyIds','colors','inStock']
const sortBy = computed(() => ['price_asc','price_desc','name_asc'].includes(route.query.sort) ? route.query.sort : 'relevance')
const isBrand = computed(() => route.params.kind === 'brand')
const categoryChoices = computed(() => {
  const options=filterOptions.value.categories
  const byId=new Map(options.map(item=>[String(item.id),item]))
  return options.map(item=>({id:String(item.id),label:[...item.ancestors.map(id=>byId.get(String(id))?.name).filter(Boolean),item.name].join(' / ')}))
    .sort((a,b)=>a.label.localeCompare(b.label))
})
let filterRequest = null
let filterSequence = 0
const optionId = value => String(value?.id ?? value)
const optionColor = value => String(value?.name ?? value)
const queryText = key => typeof route.query[key] === 'string' ? route.query[key] : ''
function selectedOptions(key, options, identify) {
  const values = queryText(key).split(',').filter(Boolean)
  return values.map(value => options.find(item => identify(item) === value) ?? value)
}
function syncDraft() {
  const number = (key,fallback) => queryText(key) !== '' && Number.isFinite(Number(queryText(key))) ? Number(queryText(key)) : fallback
  filterDraft.value = {
    minPrice:number('minPrice',filterOptions.value.minPrice),maxPrice:number('maxPrice',filterOptions.value.maxPrice),minRating:number('minRating',0),
    brands:isBrand.value ? [] : selectedOptions('brandIds',filterOptions.value.brands,optionId),
    warranties:selectedOptions('warrantyIds',filterOptions.value.warranties,optionId),
    colors:selectedOptions('colors',filterOptions.value.colors,optionColor),inStock:queryText('inStock')==='1'
  }
  categoryFilter.value = isBrand.value ? queryText('categoryIds') : ''
}
watch(() => route.fullPath, syncDraft, {immediate:true})
async function loadCollectionFilters() {
  const seq=++filterSequence
  filterRequest?.abort()
  filterRequest=new AbortController()
  const controller=filterRequest
  filterOptionsLoading.value=true
  filterOptionsError.value=''
  filterOptions.value=emptyOptions()
  syncDraft()
  const {kind,slug}=route.params
  try {
    const {data}=await api.get('/store/landings/'+kind+'/'+encodeURIComponent(slug)+'/filters',{signal:controller.signal})
    if(seq!==filterSequence || controller.signal.aborted) return
    const options=data?.data
    if(!data?.success || !options || !['brands','categories','warranties','colors'].every(k=>Array.isArray(options[k])) ||
       !Number.isSafeInteger(options.totalProducts) || options.totalProducts<0 ||
       (options.totalProducts>0 && (!Number.isFinite(options.minPrice)||!Number.isFinite(options.maxPrice)||options.minPrice<0||options.maxPrice<options.minPrice))) throw new Error('Invalid collection filter options')
    filterOptions.value={...options,minPrice:options.minPrice??0,maxPrice:options.maxPrice??0}
    syncDraft()
  } catch(error) {
    if(seq===filterSequence && !controller.signal.aborted) filterOptionsError.value='Unable to load filters for this collection. Please retry.'
  } finally {
    if(seq===filterSequence && !controller.signal.aborted) filterOptionsLoading.value=false
  }
}
watch([()=>route.params.kind,()=>route.params.slug],()=>{
  if(route.meta.landing) loadCollectionFilters()
},{immediate:true})
function trackingQuery() {
  return Object.fromEntries(Object.entries(route.query).filter(([key])=>campaignKeys.includes(key)))
}
function navigateFilters(query) {
  if (!listing.value) return
  router.push({path:landingPath(listing.value.entity),query})
}
function applyFilters() {
  const f=filterDraft.value, query=trackingQuery()
  if (sortBy.value!=='relevance') query.sort=sortBy.value
  if (filterOptionsLoading.value || filterOptionsError.value) return
  if (Number(f.minPrice)>filterOptions.value.minPrice || (queryText('minPrice')!=='' && Number(f.minPrice)===Number(queryText('minPrice')))) query.minPrice=String(f.minPrice)
  if (Number(f.maxPrice)<filterOptions.value.maxPrice || (queryText('maxPrice')!=='' && Number(f.maxPrice)===Number(queryText('maxPrice')))) query.maxPrice=String(f.maxPrice)
  if (Number(f.minRating)>0) query.minRating=String(f.minRating)
  if (!isBrand.value && f.brands.length) query.brandIds=f.brands.map(optionId).join(',')
  if (isBrand.value && categoryFilter.value) query.categoryIds=categoryFilter.value
  if (f.warranties.length) query.warrantyIds=f.warranties.map(optionId).join(',')
  if (f.colors.length) query.colors=f.colors.map(optionColor).join(',')
  if (f.inStock) query.inStock='1'
  navigateFilters(query)
}
function resetFilters() {
  categoryFilter.value=''
  const query=trackingQuery()
  if (sortBy.value!=='relevance') query.sort=sortBy.value
  navigateFilters(query)
}
function changeSort(value) {
  const query={...route.query}
  if (value==='relevance') delete query.sort
  else query.sort=value
  navigateFilters(query)
}
function landingApiParams() {
  return Object.fromEntries(Object.entries(route.query).filter(([key])=>apiFilterKeys.includes(key)))
}
const snapshot = ref(null)
const listing = ref(null)
const view = ref(null)
const error = ref('')
const categoryRoots = ref([])
const categoriesLoading = ref(true)
const categoryError = ref('')
const categoryRequest = new AbortController()

const activeNavCategory = computed(() => {
  const entity = listing.value?.entity

  if (!entity || entity.kind !== 'category') return ''

  const rootId = entity.ancestors?.[0] ?? entity.id

  return categoryRoots.value.find(
    category => String(category.id) === String(rootId)
  )?.name || entity.name
})

onMounted(async () => {
  try {
    const response = await api.get('/store/categories', {
      signal: categoryRequest.signal
    })

    const payload = response.data

    const roots = Array.isArray(payload)
      ? payload
      : payload?.data ?? payload?.categories ?? []

    if (!Array.isArray(roots)) {
      throw new Error('Invalid category response')
    }

    categoryRoots.value = roots
  } catch (error) {
    if (!categoryRequest.signal.aborted) {
      categoryError.value = 'Unable to load categories.'
    }
  } finally {
    categoriesLoading.value = false
  }
})

let request = 0
async function loadCollection() {
  const seq = ++request
  if (!route.meta.landing) return
  const path = route.path
  const fullPath = route.fullPath
  snapshot.value = discoveryFor(route)
  view.value = null
  listing.value = null
  error.value = ''
  if (snapshot.value) {
    const { title, description, image, robots, schema } = snapshot.value
    setPageMeta({ title, description, image, path, index: robots === 'index, follow' })
    setStructuredData('landing', schema)
  } else if (hasShopFilters(route.query)) {
    setStructuredData('landing', null)
  }
  if (document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== 'https://southwest.lk'+route.path)
    setStructuredData('landing',null)
  const {kind,slug,landingPage} = route.params
  const page = parseShopPage(landingPage ?? '1')
  try {
    if (!page) throw new RangeError('Page not found')
    const {data} = await api.get('/store/landings/'+kind+'/'+encodeURIComponent(slug)+'/'+page, {params:landingApiParams()})
    if (seq !== request || route.fullPath !== fullPath) return
    validateLandingResponse(data, kind, slug, page)
    const current = landingView(data.entity,page,data.pagination.totalProducts,data.data,import.meta.env.VITE_MEDIA_URL?.trim() || import.meta.env.VITE_API_URL)
    if (!hasShopFilters(route.query)) rememberLanding(current, data, page)
    setPageMeta({...current.meta,index:current.meta.index && !hasShopFilters(route.query)})
    setStructuredData('landing',hasShopFilters(route.query) ? null : current.schema)
    view.value = current
    listing.value = {...data,page}
    snapshot.value = null
  } catch (e) {
    if (seq !== request || route.fullPath !== fullPath) return
    const missing = !page || confirmedCollectionAbsence(e)
    error.value = missing ? 'Page not found' : 'This collection is temporarily unavailable.'
    if (missing) {
      if (!hasShopFilters(route.query)) discardDiscovery(path)
      snapshot.value = null
      setStructuredData('landing',null)
      setPageMeta({title:error.value+' | South West',canonicalPath:null,index:false})
    }
  }
}
watch(() => route.fullPath, loadCollection, {immediate:true})
onBeforeUnmount(() => {
  categoryRequest.abort()
  filterSequence++
  filterRequest?.abort()
  request++
  setStructuredData('landing', null)
})
</script>

<template>
  <CategoryNav
    :active-category="activeNavCategory"
    :roots="categoryRoots"
    :loading="categoriesLoading"
    :error="categoryError"
  />

  <div id="campaign-countdown-inline" />

  <main class="landing">
    <div class="landing-container">
      <template v-if="view">

        <nav class="landing-breadcrumb" aria-label="Breadcrumb">
          <template v-for="([label, path], index) in view.crumbs" :key="path">
            <span v-if="index" class="breadcrumb-separator">/</span>
            <RouterLink
              v-if="index < view.crumbs.length - 1"
              :to="path"
            >
              {{ label }}
            </RouterLink>
            <span v-else aria-current="page">{{ label }}</span>
          </template>
        </nav>

        <header class="landing-header">
          <div v-if="view.image" class="landing-image">
            <img :src="view.image" alt="" />
          </div>

          <div class="landing-heading">
            <p class="landing-eyebrow">
              {{ listing.entity.kind === 'brand'
                ? 'SHOP BY BRAND'
                : 'SHOP BY CATEGORY' }}
            </p>

            <h1>{{ view.heading }}</h1>
            <p class="landing-description">
              {{ view.meta.description }}
            </p>

            <span class="landing-count">
              {{ listing.pagination.totalProducts }} products
            </span>
          </div>
        </header>

        <section
          v-if="listing.related?.length"
          class="landing-related"
        >
          <h2>
            {{ listing.entity.kind === 'brand'
              ? 'Explore categories'
              : 'Related categories' }}
          </h2>

          <nav class="category-chips" aria-label="Related categories">
            <RouterLink
              v-for="entity in listing.related"
              :key="entity.id"
              :to="landingPath(entity)"
              class="category-chip"
            >
              {{ entity.name }}
              <span aria-hidden="true">›</span>
            </RouterLink>
          </nav>
        </section>

        <div class="landing-shop-layout">
          <div class="landing-sidebar">
            <p v-if="filterOptionsLoading" role="status">Loading collection filters…</p>
            <div v-else-if="filterOptionsError">
              <p role="status">{{ filterOptionsError }}</p>
              <button type="button" class="landing-apply" @click="loadCollectionFilters">Retry filters</button>
            </div>
            <p v-else-if="!filterOptions.totalProducts">No filters available for this collection.</p>
            <template v-else>
            <ProductFilters
              v-model:filters="filterDraft"
              :min-available-price="filterOptions.minPrice"
              :max-available-price="filterOptions.maxPrice"
              :price-step="1"
              :brands="isBrand ? [] : filterOptions.brands"
              :warranty-options="filterOptions.warranties"
              :colors="filterOptions.colors"
              @apply="applyFilters"
              @reset="resetFilters"
            />
            <label v-if="isBrand && categoryChoices.length" class="landing-category-filter">
              Category
              <select v-model="categoryFilter">
                <option value="">All categories</option>
                <option v-for="choice in categoryChoices" :key="choice.id" :value="choice.id">{{ choice.label }}</option>
              </select>
            </label>
            <button type="button" class="landing-apply" @click="applyFilters">Apply filters</button>
            </template>
          </div>
          <section class="landing-results" aria-label="Products">
            <div class="landing-toolbar">
              <div class="toolbar-heading">
                <h2>Products</h2>
                <span v-if="listing.data.length">Showing {{ (listing.page - 1) * 20 + 1 }} to {{ (listing.page - 1) * 20 + listing.data.length }} of {{ listing.pagination.totalProducts }} products</span>
                <span v-else>0 products</span>
              </div>
              <div class="landing-tools">
                <div class="landing-view-toggle" role="group" aria-label="Product view">
                  <button type="button" :aria-pressed="viewMode==='grid'" aria-label="Grid view" @click="viewMode='grid'">▦</button>
                  <button type="button" :aria-pressed="viewMode==='list'" aria-label="List view" @click="viewMode='list'">☰</button>
                </div>
                <ProductSort :sort-by="sortBy" @update:sort-by="changeSort" />
              </div>
            </div>
        <ProductGrid
          v-if="listing.data.length"
          :products="listing.data"
          :view="viewMode"
        />

        <div v-else class="landing-empty">
          <svg
            width="42"
            height="42"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.3"
            aria-hidden="true"
          >
            <path d="m3 7 9-4 9 4v11l-9 4-9-4z"/>
            <path d="m3 7 9 4 9-4M12 11v11"/>
          </svg>
          <h2>No products available</h2>
          <p>No products are available in this collection.</p>
        </div>

        <nav
          v-if="listing.pagination.totalPages > 1"
          class="landing-pagination"
          aria-label="Pagination"
        >
          <RouterLink
            v-if="listing.page > 1"
            rel="prev"
            :to="{
              path: landingPath(listing.entity, listing.page - 1),
              query: route.query
            }"
          >
            ‹ Previous
          </RouterLink>

          <RouterLink
            v-for="n in numberedShopPages(
              listing.page,
              listing.pagination.totalPages
            )"
            :key="n"
            :aria-current="n === listing.page ? 'page' : undefined"
            :aria-label="'Page ' + n"
            :to="{
              path: landingPath(listing.entity, n),
              query: route.query
            }"
          >
            {{ n }}
          </RouterLink>

          <RouterLink
            v-if="listing.page < listing.pagination.totalPages"
            rel="next"
            :to="{
              path: landingPath(listing.entity, listing.page + 1),
              query: route.query
            }"
          >
            Next ›
          </RouterLink>
        </nav>
          </section>
        </div>

      </template>

      <DiscoveryFallback v-else-if="snapshot" :snapshot="snapshot" :retry="Boolean(error)" show-heading @retry="loadCollection" />
      <div v-else class="landing-state">
        <p role="status">{{ error || 'Loading products…' }}</p>
      </div>
    </div>
  </main>
</template>

<style scoped>
.landing {
  min-height: 60vh;
  padding: 28px 0 64px;
  color: var(--color-text, #20242b);
}

.landing-container {
  width: min(100% - 40px, 1440px);
  margin: 0 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

.landing-breadcrumb {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 24px;
  color: var(--color-text-muted, #737985);
  font-size: 13px;
}

.landing-breadcrumb a {
  color: inherit;
  text-decoration: none;
}

.landing-breadcrumb a:hover {
  color: var(--color-primary, #263b63);
}

.breadcrumb-separator {
  opacity: .55;
}

.landing-breadcrumb [aria-current="page"] {
  font-weight: 600;
  color: var(--color-text, #20242b);
}

.landing-header {
  display: flex;
  align-items: center;
  gap: 28px;
  padding: 28px 32px;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 16px;
  background: var(--color-surface, #fff);
  margin-bottom: 28px;
}

.landing-image {
  flex: 0 0 132px;
  width: 132px;
  height: 132px;
  padding: 15px;
  box-sizing: border-box;
  display: grid;
  place-items: center;
  background: var(--color-surface-muted, #f8f9fb);
  border-radius: 12px;
  overflow: hidden;
}

.landing-image img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.landing-heading {
  min-width: 0;
  flex: 1;
}

.landing-eyebrow {
  margin: 0 0 8px;
  color: var(--color-primary, #263b63);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .14em;
}

.landing-heading h1 {
  margin: 0;
  font-size: clamp(26px, 3vw, 38px);
  line-height: 1.2;
  font-weight: 750;
}

.landing-description {
  margin: 10px 0 14px;
  color: var(--color-text-muted, #737985);
  font-size: 14px;
  line-height: 1.65;
}

.landing-count {
  display: inline-flex;
  padding: 6px 12px;
  background: var(--color-surface-muted, #f0f2f5);
  border-radius: 20px;
  font-size: 12px;
  font-weight: 600;
}

.landing-related {
  margin-bottom: 28px;
}

.landing-related h2,
.toolbar-heading h2 {
  font-size: 18px;
  font-weight: 700;
  margin: 0 0 14px;
}

.category-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.category-chip {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  padding: 10px 15px;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  background: var(--color-surface, #fff);
  color: var(--color-text, #20242b);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  transition: color .15s, border-color .15s;
}

.category-chip:hover {
  border-color: var(--color-primary, #263b63);
  color: var(--color-primary, #263b63);
}

.landing-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border-top: 1px solid var(--color-border, #e5e7eb);
  padding: 20px 0;
  margin-bottom: 4px;
}

.toolbar-heading h2 {
  margin-bottom: 5px;
}

.toolbar-heading span {
  font-size: 13px;
  color: var(--color-text-muted, #737985);
}

.landing-filter {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  padding: 11px 17px;
  min-height: 42px;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  background: var(--color-surface, #fff);
  color: var(--color-text, #20242b);
  text-decoration: none;
  font-size: 13px;
  font-weight: 600;
  box-sizing: border-box;
}

.landing-filter:hover {
  border-color: var(--color-primary, #263b63);
  color: var(--color-primary, #263b63);
}

.landing-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 32px;
}

.landing-pagination a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 42px;
  min-height: 42px;
  padding: 8px 14px;
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 8px;
  background: var(--color-surface, #fff);
  color: var(--color-text, #20242b);
  font-size: 14px;
  text-decoration: none;
  box-sizing: border-box;
}

.landing-pagination [aria-current="page"] {
  background: var(--color-primary, #263b63);
  border-color: var(--color-primary, #263b63);
  color: #fff;
  font-weight: 700;
}

.landing-empty,
.landing-state {
  padding: 55px 24px;
  text-align: center;
  background: var(--color-surface, #fff);
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 12px;
  color: var(--color-text-muted, #737985);
}

.landing-empty svg {
  margin-bottom: 14px;
}

.landing-empty h2 {
  margin: 0 0 8px;
  font-size: 20px;
  color: var(--color-text, #20242b);
}

.landing a:focus-visible {
  outline: 2px solid var(--color-primary, #263b63);
  outline-offset: 3px;
}

@media (max-width: 600px) {
  .landing {
    padding: 18px 0 40px;
  }

  .landing-container {
    width: min(100% - 28px, 1440px);
  }

  .landing-header {
    padding: 18px;
    align-items: flex-start;
    gap: 14px;
    border-radius: 12px;
  }

  .landing-image {
    flex-basis: 64px;
    width: 64px;
    height: 64px;
    padding: 8px;
  }

  .landing-heading h1 {
    font-size: 23px;
  }

  .landing-description {
    font-size: 13px;
  }

  .landing-eyebrow {
    font-size: 10px;
  }

  .category-chips {
    gap: 7px;
  }

  .category-chip {
    padding: 8px 10px;
    font-size: 12px;
  }

  .landing-toolbar {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .landing-filter {
    width: 100%;
  }
}

/* Allow six product cards per row on landing pages */
.landing :deep(.product-grid:not(.is-list)) {
  --max-cols: 5;
}


/* Keep the existing Shop filter design and responsive toggle. */
.landing-shop-layout {
  display: grid;
  grid-template-columns: minmax(0, 220px) minmax(0, 1fr);
  gap: 26px;
  align-items: start;
}
.landing-sidebar, .landing-results { min-width: 0; }
.landing-sidebar { padding-top: 17px; }
.landing-tools, .landing-view-toggle { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.landing-view-toggle button {
  min-width: 38px; min-height: 38px; font: inherit; font-size: 18px;
  border: 1px solid var(--color-border, #e5e7eb); border-radius: 8px;
  background: var(--color-surface, #fff); color: var(--color-text); cursor: pointer;
}
.landing-view-toggle button[aria-pressed="true"] {
  color: var(--color-primary); border-color: var(--color-primary);
}
.landing-category-filter {
  display: grid; gap: 10px; padding: 18px 0;
  border-top: 1px solid var(--color-border-soft); color: var(--color-primary);
  font-size: var(--font-size-sm); font-weight: 600;
}
.landing-category-filter select {
  width: 100%; min-width: 0; padding: 10px; font: inherit;
  border: 1px solid var(--color-border); border-radius: 8px;
  color: var(--color-text); background: var(--color-surface);
}
.landing-apply {
  width: 100%; min-height: 42px; padding: 10px 14px; margin: 12px 0 0;
  border: 0; border-radius: 8px; font: inherit; font-size: 13px; font-weight: 600;
  background: var(--color-primary, #a51e37); color: var(--color-on-primary, #fff); cursor: pointer;
}
.landing button:focus-visible, .landing select:focus-visible {
  outline: 2px solid var(--color-focus-outline, #a51e37); outline-offset: 2px;
}
@media (max-width: 850px) {
  .landing-shop-layout { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .landing-sidebar { padding-top: 0; }
  .landing-toolbar { flex-wrap: wrap; }
}
</style>
