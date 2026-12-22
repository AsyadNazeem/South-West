import { SITE_ORIGIN, productPathFor } from './productSeo.js'
import { landingPath } from './landingPage.js'
import { hasShopFilters, numberedShopPages } from './shopPagination.js'

const slug = '[a-z0-9]+(?:-[a-z0-9]+)*'
const page = '(?:/page/(?:[2-9]|[1-9][0-9]{1,3}))?'
const landing = new RegExp(`^/(?:category|brand)/${slug}${page}$`)
const shop = new RegExp(`^/shop${page}$`)
const product = new RegExp(`^/product/${slug}-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`, 'i')
const directory = /^\/(?:categories|brands|offers)$/
const snapshots = new Map()

function safeLink(href) {
  return typeof href === 'string' &&
    (href === '/' || landing.test(href) || shop.test(href) || directory.test(href) || product.test(href))
}

function storeSnapshot(snapshot) {
  snapshots.delete(snapshot.path)
  if (snapshots.size >= 12) snapshots.delete(snapshots.keys().next().value)
  snapshots.set(snapshot.path, snapshot)
}

export function rememberDiscovery(route, heading, links, schema = null) {
  if (hasShopFilters(route.query)) return
  const path = route.path
  if (document.head.querySelector('link[rel="canonical"]')?.href !== SITE_ORIGIN + path) return
  storeSnapshot({path, heading, links:links.filter(link => safeLink(link.href) && typeof link.label === 'string' && link.label.trim()),
    title:document.title, description:document.head.querySelector('meta[name="description"]')?.content,
    robots:document.head.querySelector('meta[name="robots"]')?.content, schema})
}

export function snapshotAttributes(path) {
  if (!landing.test(path) && !shop.test(path) && !directory.test(path)) throw new Error('Invalid snapshot route')
  return `data-discovery-version="1" data-discovery-path="${path}"`
}

// Version 1 is a read-only projection of the verified document. Prices,
// stock, cart markup and arbitrary HTML are deliberately not captured.
export function readDiscoverySnapshot(doc, location) {
  const path = location.pathname
  const root = doc.querySelector('#app > [data-discovery-version="1"]')
  if (root?.getAttribute('data-discovery-path') !== path ||
      hasShopFilters(Object.fromEntries(new URLSearchParams(location.search)))) return null
  try { snapshotAttributes(path) } catch { return null }
  const canonicals = doc.head.querySelectorAll('link[rel~="canonical"]')
  if (canonicals.length !== 1 || canonicals[0].getAttribute('href') !== SITE_ORIGIN + path) return null
  const robots = doc.head.querySelector('meta[name="robots"]')?.content
  if (!['index, follow', 'noindex, nofollow'].includes(robots)) return null
  const heading = root.querySelector('h1')?.textContent.trim()
  const description = doc.head.querySelector('meta[name="description"]')?.content
  if (!heading || !description) return null
  const links = [...root.querySelectorAll('a[href]')].flatMap(anchor => {
    const href = anchor.getAttribute('href')
    const label = anchor.textContent.trim()
    if (!label || !safeLink(href)) return []
    return [{ href, label, rel: anchor.getAttribute('rel'), current: anchor.getAttribute('aria-current'),
      group: anchor.closest('nav')?.getAttribute('aria-label') || (product.test(href) ? 'Products' : 'Explore') }]
  })
  const items = links.filter(link => product.test(link.href))
  if (new Set(items.map(link => link.href)).size !== items.length) return null
  const schemaNode = doc.getElementById('southwest-jsonld-landing')
  let schema = null
  if (schemaNode) {
    try {
      schema = JSON.parse(schemaNode.textContent)
      if (schema?.['@type'] !== 'CollectionPage' || schema.url !== SITE_ORIGIN + path) return null
    } catch { return null }
  }
  return { path, heading, description, robots, links, schema, title: doc.title,
    image: doc.head.querySelector('meta[property="og:image"]')?.content }

}

export function captureDiscoverySnapshot() {
  const snapshot = readDiscoverySnapshot(document, window.location)
  if (snapshot) storeSnapshot(snapshot)
}

export function discoveryFor(route) {
  return hasShopFilters(route.query) ? null : snapshots.get(route.path) ?? null
}

export function discardDiscovery(path) {
  snapshots.delete(path)
}

export function rememberLanding(view, response, page) {
  const { entity, data, pagination } = response
  const { path, title, description, index, image } = view.meta
  const nav = number => landingPath(entity, number)
  const link = (href, label, group, extra = {}) => ({ href, label, group, ...extra })
  const links = view.crumbs.map(([label, href]) => link(href, label, 'Breadcrumb'))
  for (const row of response.related ?? []) links.push(link(landingPath(row), row.name, 'Related categories'))
  links.push(...data.map(row => link(productPathFor(row), row.item_name, 'Products')))
  if (page > 1) links.push(link(nav(page - 1), 'Previous', 'Pagination', { rel:'prev' }))
  links.push(...numberedShopPages(page, pagination.totalPages).map(n =>
    link(nav(n), String(n), 'Pagination', { current:n === page ? 'page' : undefined })))
  if (page < pagination.totalPages) links.push(link(nav(page + 1), 'Next', 'Pagination', { rel:'next' }))
  storeSnapshot({ path, title, description, image, heading:view.heading, schema:view.schema,
    robots:index ? 'index, follow' : 'noindex, nofollow', links })
}

export function validateLandingResponse(data, kind, slug, page) {
  const total = data?.pagination?.totalProducts
  const pages = Math.max(1, Math.ceil(total / 20))
  const paths = Array.isArray(data?.data) ? data.data.map(row => row && productPathFor(row)) : null
  if (data?.success !== true || data.entity?.kind !== kind || data.entity?.slug !== slug ||
      typeof data.entity.name !== 'string' || !data.entity.name.trim() || !Array.isArray(data.entity.ancestors) ||
      !Number.isSafeInteger(total) || total < 0 || data.pagination.totalPages !== pages || page > pages ||
      (data.related != null && (!Array.isArray(data.related) || data.related.some(row => {
        try { return !row?.name?.trim() || !landingPath(row) } catch { return true }
      }))) ||
      !paths || data.data.some(row => typeof row?.item_name !== 'string' || !row.item_name.trim()) || paths.length !== Math.min(20, total - (page - 1) * 20) ||
      paths.some(path => !path) || new Set(paths).size !== paths.length) throw new Error('Invalid collection response')
}

export function confirmedCollectionAbsence(error) {
  const response = error?.response
  // The public catalogue emits this JSON envelope for authoritative missing
  // collections and out-of-range pages. Edge HTML or generic errors do not qualify.
  return [404, 410].includes(response?.status) &&
    /^application\/json(?:\s*;|$)/i.test(response.headers?.['content-type'] || '') &&
    response.data?.success === false && Object.keys(response.data).length === 1
}
