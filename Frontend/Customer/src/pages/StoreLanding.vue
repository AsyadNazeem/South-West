<script setup>
import { ref, watch, onBeforeUnmount } from 'vue'
import { useRoute } from 'vue-router'
import api from '@/services/api'
import ProductGrid from '@/components/products/ProductGrid.vue'
import { setPageMeta } from '@/composables/usePageMeta'
import { setStructuredData } from '@/utils/structuredData'
import { landingPath, landingView } from '@/utils/landingPage'
import { numberedShopPages, hasShopFilters, parseShopPage } from '@/utils/shopPagination'

const route = useRoute()
const listing = ref(null)
const view = ref(null)
const error = ref('')
let request = 0
watch(() => route.fullPath, async () => {
  const seq = ++request
  if (!route.meta.landing) return
  view.value = null
  listing.value = null
  error.value = ''
  if (document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== 'https://southwest.lk'+route.path)
    setStructuredData('landing',null)
  const {kind,slug,landingPage} = route.params
  const page = parseShopPage(landingPage ?? '1')
  try {
    if (!page) throw new RangeError('Page not found')
    const {data} = await api.get('/store/landings/'+kind+'/'+encodeURIComponent(slug)+'/'+page)
    if (seq !== request) return
    const current = landingView(data.entity,page,data.pagination.totalProducts,data.data,import.meta.env.VITE_MEDIA_URL?.trim() || import.meta.env.VITE_API_URL)
    setPageMeta({...current.meta,index:current.meta.index && !hasShopFilters(route.query)})
    setStructuredData('landing',current.schema)
    view.value = current
    listing.value = {...data,page}
  } catch (e) {
    if (seq !== request) return
    error.value = e instanceof RangeError || e.response?.status === 404 ? 'Page not found' : 'This collection is temporarily unavailable.'
    setStructuredData('landing',null)
    setPageMeta({title:error.value+' | South West',canonicalPath:null,index:false})
  }
},{immediate:true})
onBeforeUnmount(()=>{ request++; setStructuredData('landing',null) })
</script>

<template>
  <main class="landing">
    <template v-if="view">
      <nav aria-label="Breadcrumb"><RouterLink v-for="[label,path] in view.crumbs" :key="path" :to="path">{{ label }}</RouterLink></nav>
      <img v-if="view.image" :src="view.image" alt="" width="96">
      <h1>{{ view.heading }}</h1><p>{{ view.meta.description }}</p><p>{{ listing.pagination.totalProducts }} products</p>
      <nav aria-label="Related categories"><RouterLink v-for="entity in listing.related" :key="entity.id" :to="landingPath(entity)">{{ entity.name }}</RouterLink></nav>
      <RouterLink :to="{path:'/shop',query:{...route.query,[listing.entity.kind]:listing.entity.id}}">Filter and sort products</RouterLink>
      <ProductGrid v-if="listing.data.length" :products="listing.data" />
      <p v-else>No products are available in this collection.</p>
      <nav aria-label="Pagination">
        <RouterLink v-if="listing.page > 1" rel="prev" :to="{path:landingPath(listing.entity,listing.page-1),query:route.query}">Previous</RouterLink>
        <RouterLink v-for="n in numberedShopPages(listing.page,listing.pagination.totalPages)" :key="n" :aria-current="n===listing.page?'page':undefined" :to="{path:landingPath(listing.entity,n),query:route.query}">{{ n }}</RouterLink>
        <RouterLink v-if="listing.page < listing.pagination.totalPages" rel="next" :to="{path:landingPath(listing.entity,listing.page+1),query:route.query}">Next</RouterLink>
      </nav>
    </template>
    <p v-else role="status">{{ error || 'Loading products…' }}</p>
  </main>
</template>

<style scoped>
.landing { max-width:76rem; margin:0 auto; padding:clamp(1rem,3vw,3rem); overflow-wrap:anywhere }
nav { display:flex; flex-wrap:wrap; gap:.75rem; margin:1rem 0 }
nav a { padding:.4rem; color:inherit }
[aria-current=page] { font-weight:bold }
</style>
