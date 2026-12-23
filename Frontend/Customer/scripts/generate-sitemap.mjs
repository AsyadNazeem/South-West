import {sourceIdentity} from './seoSource.mjs'
import { variantSeoImage } from '../src/utils/variantSeoImage.js'
import {landingPath} from '../src/utils/landingPage.js'
import {landingMarker, writeLandings, groupLandings} from './landingPages.mjs'
import { writeShopPages } from './shopPages.mjs'
import { escapeHtml, updateMeta, updateCanonical } from './htmlMeta.mjs'
import { removeHomeIntroduction, removeHomepageOrganizationSchema, writeHomepageOrganizationSchema } from './homepageStructuredData.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { variantSnapshotEntries } from './variantSnapshots.mjs'
import { isActiveVariant } from '../src/utils/variantUrl.js'
import { loadEnv } from 'vite'
import { selectDefaultVariant } from '../src/utils/productOffer.js'
import { productSchema as sharedProductSchema } from '../src/utils/structuredData.js'

import { productMetadata, productPathFor, SITE_ORIGIN as SITE_URL } from '../src/utils/productSeo.js'
const env = loadEnv('production', process.cwd(), '')
const apiBase = (process.env.VITE_API_URL || env.VITE_API_URL)?.replace(/\/+$/, '')

if (!apiBase) {
  throw new Error('Set VITE_API_URL before generating SEO pages.')
}

const staticPaths = [
  '/',
  '/shop',
  '/categories',
  '/brands',
  '/offers',
  '/about',
  '/contact',
  '/faq',
  '/shipping',
  '/returns',
  '/privacy-policy',
  '/terms',
]

const urls = new Set(staticPaths)
const seenCursors = new Set()
let invalidActiveRecords = 0
const products = []
const listingOffers = new Map()
// Opt-in until routing, publication and rollback support are validated.
const generateVariantSnapshots = process.env.SW_SEO_VARIANT_SNAPSHOTS === '1'
const strictRefresh = process.env.SW_SEO_STRICT_REFRESH === '1'

async function fetchProducts() {
  let seed = ''
  let cursor = ''

  for (let page = 0; page < 1000; page += 1) {
    const params = new URLSearchParams({
      paginate: '1',
      limit: '100',
    })

    if (seed) params.set('seed', seed)
    if (cursor) params.set('cursor', cursor)

    const response = await fetch(
      `${apiBase}/store/products?${params}`,
      { signal: AbortSignal.timeout(20000) }
    )

    if (!response.ok) {
      throw new Error(`Product API returned HTTP ${response.status}`)
    }

    const payload = await response.json()

    if (
      !payload ||
      payload.success === false ||
      !Array.isArray(payload.data) ||
      !payload.pagination
    ) {
      throw new Error('Product API returned an unexpected paginated response.')
    }

    if (payload.data.length === 0 && (cursor || payload.pagination.hasMore)) throw new Error('Incomplete catalog page')
    for (const product of payload.data) {
      const path = productPathFor(product)
      if ([false, 0, '0'].includes(product?.is_active)) continue
      if (!path) {
        invalidActiveRecords++
        if (strictRefresh) throw new Error('Invalid public product URL')
        continue
      }

      if (strictRefresh && urls.has(path)) throw new Error('Duplicate catalog product: ' + path)
      urls.add(path)
      products.push({ ...product, path })
    }

    const pagination = payload.pagination

    if (seed && pagination.seed !== seed) throw new Error('Catalog pagination seed changed')
    if (pagination.hasMore === false) {
      if (pagination.nextCursor != null) throw new Error('Conflicting terminal catalog cursor')
      break
    }

    if (
      pagination.hasMore !== true ||
      typeof pagination.nextCursor !== 'string' ||
      !pagination.nextCursor.trim()
    ) {
      throw new Error('Product API returned invalid pagination cursor metadata.')
    }

    if (
      typeof pagination.seed !== 'string' ||
      !pagination.seed.trim() ||
      (seed && pagination.seed !== seed)
    ) {
      throw new Error('Product API returned invalid pagination seed metadata.')
    }

    seed = pagination.seed
    cursor = pagination.nextCursor

    if (seenCursors.has(cursor)) {
      throw new Error('Product API repeated a sitemap pagination cursor.')
    }

    seenCursors.add(cursor)

    if (page === 999) {
      throw new Error('Product pagination stopped after 1000 pages.')
    }
  }
}

async function fetchVariants(product) {
  const maxAttempts = 3
  const timeoutMs = 15000

  const url =
    `${apiBase}/store/products/${encodeURIComponent(product.id)}/variants`

  let lastError

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let retryable = false

    try {
      let response

      try {
        response = await fetch(url, {
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        retryable =
          error.name === 'TimeoutError' ||
          error.name === 'AbortError' ||
          error instanceof TypeError

        throw error
      }

      if (!response.ok) {
        retryable =
          response.status === 429 ||
          response.status >= 500

        // Release the unused response body before retrying.
        if (response.body) {
          await response.body.cancel().catch(() => {})
        }

        throw new Error(
          `Variant API returned HTTP ${response.status}`
        )
      }

      let payload

      try {
        payload = await response.json()
      } catch (error) {
        retryable =
          error.name === 'TimeoutError' ||
          error.name === 'AbortError' ||
          error instanceof TypeError

        throw error
      }

      if (
        !payload ||
        payload.success === false ||
        !Array.isArray(payload.data)
      ) {
        throw new Error(
          'Variant API returned an unexpected response.'
        )
      }

      return payload.data.filter(
        isActiveVariant
      )

    } catch (error) {
      lastError = error

      if (!retryable || attempt === maxAttempts) {
        break
      }

      const delayMs = 1000 * (2 ** (attempt - 1))

      console.warn(
        `Variant request for product ${product.id} failed ` +
        `(attempt ${attempt}/${maxAttempts}): ${error.message}. ` +
        `Retrying in ${delayMs}ms.`
      )

      await new Promise(
        resolve => setTimeout(resolve, delayMs)
      )
    }
  }

  if (strictRefresh) {
    throw lastError
  }

  console.warn(
    `Could not retrieve variants for product ${product.id}: ` +
    `${lastError.message}`
  )

  return null
}

function getActualProductImage(product, variant = null) {
  const verified = variantSeoImage(product, variant)

  if (verified) return verified

  const primaryImage = Array.isArray(product.images)
    ? product.images.find(image => image?.is_primary) || product.images[0]
    : null

  return (
    product.image ||
    product.image_url ||
    primaryImage?.url ||
    null
  )
}

function createStaticProductData(product, variants) {
  return JSON.stringify({ product, variants: variants || [] })
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
}

function createVisibleProductSpecifications(product, variant) {
  const rows = []

  function cleanText(value) {
    if (typeof value !== 'string') return ''

    const text = value.trim()

    if (!text || text.length > 160) return ''

    if (/^(?:any|n\/a|na|none|null|undefined|unknown|-)$/i.test(text)) {
      return ''
    }

    if (/[<>\u0000-\u001f\u007f]/.test(text)) {
      return ''
    }

    return text
  }

  function add(label, value) {
    const text = cleanText(value)

    if (text) {
      rows.push([label, text])
    }
  }

  const attributes =
    variant?.attributes &&
    typeof variant.attributes === 'object' &&
    !Array.isArray(variant.attributes)
      ? variant.attributes
      : {}

  if (variant) {
    add('Variant SKU', variant.variant_sku)
    add('Model', attributes.Model)

    const capacity = cleanText(attributes.Capacity)

    if (
      /^\d+(?:\.\d+)?\s*(?:MB|GB|TB)$/i.test(capacity) &&
      parseFloat(capacity) > 0
    ) {
      add('Capacity', capacity)
    }

    const cableLength = cleanText(
      attributes['Cable Length']
    )

    if (
      /^\d+(?:\.\d+)?\s*(?:mm|cm|m)$/i.test(cableLength) &&
      parseFloat(cableLength) > 0
    ) {
      add('Cable Length', cableLength)
    }

    const storageType = cleanText(
      attributes['Storage Type']
    )

    if (/^(?:SSD|HDD|NVME|SATA)$/i.test(storageType)) {
      add('Storage Type', storageType)
    }

    const ramType = cleanText(attributes['RAM Type'])

    if (/^DDR[345]$/i.test(ramType)) {
      add('RAM Type', ramType)
    }

    add('Processor', attributes.Processor)

    const wireless = attributes.Wireless

    if (
      wireless === true ||
      (
        typeof wireless === 'string' &&
        wireless.trim().toLowerCase() === 'true'
      )
    ) {
      add('Wireless', 'Yes')
    } else if (
      wireless === false ||
      (
        typeof wireless === 'string' &&
        wireless.trim().toLowerCase() === 'false'
      )
    ) {
      add('Wireless', 'No')
    }
  }

  const variantCondition = cleanText(
    attributes.Condition
  )

  const productCondition = cleanText(
    product.condition
  )

  const condition =
    variantCondition || productCondition

  if (
    /^(?:new|used|refurbished)$/i.test(condition) &&
    (
      !variantCondition ||
      !productCondition ||
      variantCondition.toLowerCase() ===
        productCondition.toLowerCase()
    )
  ) {
    add('Condition', condition)
  }

  const warranty = cleanText(product.warranty)

  if (
    /^[1-9]\d*\s+(?:month|months|year|years)$/i.test(warranty)
  ) {
    add('Warranty', warranty)
  }

  if (!rows.length) return ''

  const heading = variant
    ? 'Selected variant specifications'
    : 'Product information'

  return `
    <section class="static-product-specifications">
      <h2>${escapeHtml(heading)}</h2>
      <dl>
        ${rows.map(([label, value]) => `
          <dt><strong>${escapeHtml(label)}</strong></dt>
          <dd>${escapeHtml(value)}</dd>
        `).join('')}
      </dl>
    </section>`
}

function createVisibleProductDetails(product, productSchema, explicitVariant = null) {
  const name = String(
    product.item_name ||
    product.name ||
    product.product_name ||
    'Product'
  ).trim() || 'Product'

  const brand = String(
    product.brand_name ||
    (typeof product.brand === 'string'
      ? product.brand
      : product.brand?.name) ||
    ''
  ).trim()

  const sku = String(
    explicitVariant ? (explicitVariant.variant_sku || '') : (product.item_code || product.sku || '')
  ).trim()

  const visibleDescription = String(
    productSchema?.description || ''
  ).trim()

  const offer = productSchema?.offers

  let image = ''

  const primaryImage = Array.isArray(product.images)
    ? product.images.find(item => item?.is_primary) ||
      product.images[0]
    : null

  for (const source of [
    productSchema?.image,
    product.image,
    product.image_url,
    primaryImage?.url
  ]) {
    if (typeof source !== 'string' || !source.trim()) {
      continue
    }

    try {
      const url = new URL(source, SITE_URL)

      if (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        url.pathname !== '/' &&
        url.pathname !== '/SWShareImage.png'
      ) {
        image = url.href
        break
      }
    } catch {
      // Ignore invalid catalog image URLs.
    }
  }

  const price = offer?.price
    ? Number(offer.price)
    : NaN

  const formattedPrice =
    Number.isFinite(price) && price > 0
      ? `LKR ${price.toLocaleString('en-LK', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        })}`
      : ''

  const availability =
    offer?.availability === 'https://schema.org/InStock'
      ? 'In stock'
      : offer?.availability === 'https://schema.org/OutOfStock'
        ? 'Out of stock'
        : ''

  return `
    <section class="static-product-details">
      <h1>${escapeHtml(name)}</h1>

      ${image ? `
        <img
          src="${escapeHtml(image)}"
          alt="${escapeHtml(name)}"
          style="display:block;max-width:100%;width:360px;height:auto;object-fit:contain;"
        />
      ` : ''}

      ${formattedPrice ? `
        <p class="static-product-price">
          <strong>${escapeHtml(formattedPrice)}</strong>
        </p>
      ` : ''}

      ${availability ? `
        <p class="static-product-availability">
          ${escapeHtml(availability)}
        </p>
      ` : ''}

      ${brand && explicitVariant?.manufacturer_brand_unknown !== true && productSchema?.brand ? `
        <p>
          <strong>Brand:</strong>
          ${escapeHtml(brand)}
        </p>
      ` : ''}

      ${sku ? `
        <p>
          <strong>Product SKU:</strong>
          ${escapeHtml(sku)}
        </p>
      ` : ''}

      ${visibleDescription ? `
        <p class="static-product-description">
          ${escapeHtml(visibleDescription)}
        </p>
      ` : ''}

      <p>
        Enable JavaScript to check current prices,
        availability and purchasing options.
      </p>
    </section>`
}

function createProductHtml(template, product, variant, variants, explicitVariant = false) {
  const name = String(
    product.item_name || product.name || product.product_name || 'Product'
  ).trim()

  const {
    title,
    description: fallbackDescription,
    canonicalUrl,
    image: fallbackImage,
    type
  } = productMetadata(product)

  const imageUrl =
    variantSeoImage(product, variant) || fallbackImage

  const productSchema = variant
    ? sharedProductSchema(
        product,
        canonicalUrl,
        getActualProductImage(product, variant),
        variant,
        variants
      )
    : null

  const description =
    variant?.variant_description || fallbackDescription

  if (productSchema && !explicitVariant) listingOffers.set(product.path, productSchema)

  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Home',
        item: SITE_URL,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: 'Shop',
        item: `${SITE_URL}/shop`,
      },
      {
        '@type': 'ListItem',
        position: 3,
        name,
        item: canonicalUrl,
      },
    ],
  }

  const schemas = [
    ...(productSchema ? [productSchema] : []),
    breadcrumbSchema,
  ]

  let html = template.replace(
    /<title>[\s\S]*?<\/title>/i,
    () => `<title>${escapeHtml(title)}</title>`
  )

  html = updateMeta(html, 'name', 'description', description)
  html = updateMeta(html, 'name', 'robots', explicitVariant ? 'noindex, nofollow' : 'index, follow')
  html = updateMeta(html, 'property', 'og:type', type)
  html = updateMeta(html, 'property', 'og:title', title)
  html = updateMeta(html, 'property', 'og:description', description)
  html = updateMeta(html, 'property', 'og:url', canonicalUrl)
  html = updateMeta(html, 'property', 'og:image', imageUrl)
  html = updateMeta(html, 'name', 'twitter:title', title)
  html = updateMeta(html, 'name', 'twitter:description', description)
  html = updateMeta(html, 'name', 'twitter:image', imageUrl)
  html = updateCanonical(html, canonicalUrl)

  const jsonLd = schemas
    .map(schema => {
      const json = JSON.stringify(schema)
        .replaceAll('<', '\\u003c')
        .replaceAll('>', '\\u003e')
        .replaceAll('&', '\\u0026')

      const key = schema === productSchema ? 'product' : 'breadcrumb'
      return `<script id="southwest-jsonld-${key}" type="application/ld+json">${json}</script>`
    })
    .join('\n    ')

  const staticProductData = `<script id="southwest-product-data" type="application/json">${createStaticProductData(product, variants)}</script>`

  const initialContent = `<main class="product-page" data-static-product-preview>
      <nav class="breadcrumbs" aria-label="Breadcrumb">
        <a href="/">Home</a>
        <span aria-hidden="true">/</span>
        <a href="/shop">Shop</a>
        <span aria-hidden="true">/</span>
        <span aria-current="page">${escapeHtml(name)}</span>
      </nav>
      ${['category','brand'].filter(kind=>product[kind+'_path']).map(kind=>'<a href="'+escapeHtml(product[kind+'_path'])+'">'+escapeHtml(product[kind])+'</a>').join(' · ')}
      ${createVisibleProductDetails(product, productSchema, explicitVariant ? variant : null)}
      ${createVisibleProductSpecifications(product, variant)}
    </main>`

  const appContainer = '<div id="app"></div>'

  if (html.split(appContainer).length !== 2) {
    throw new Error('Expected exactly one empty application container.')
  }

  return html
    .replace(appContainer, () => `<div id="app">${initialContent}</div>`)
    .replace('</head>', () => `    ${jsonLd}\n    ${staticProductData}\n</head>`)
}

async function generateProductPages(template) {
  let generated = 0
  let generatedVariants = 0
  if (generateVariantSnapshots) {
    // A fresh directory prevents retired variant files surviving a rebuild.
    await mkdir(resolve('dist', 'product-variants'))
  }
  const concurrency = 6

  for (let start = 0; start < products.length; start += concurrency) {
    const batch = products.slice(start, start + concurrency)

    const results = await Promise.all(
      batch.map(async product => ({
        product,
        variants: await fetchVariants(product),
      }))
    )

    for (const { product, variants } of results) {
      const variant = selectDefaultVariant(variants)

      const outputDirectory = resolve('dist', 'product')
      const outputFile = resolve('dist', '.' + product.path + '.html')

      await mkdir(outputDirectory, { recursive: true })
      await writeFile(
        outputFile,
        createProductHtml(template, product, variant, variants),
        'utf8'
      )

      if (generateVariantSnapshots) {
        for (const entry of variantSnapshotEntries(product, variants)) {
          const file = resolve('dist', entry.file)
          await mkdir(dirname(file), { recursive: true })
          await writeFile(file, createProductHtml(template, product, entry.variant, variants, true), 'utf8')
          generatedVariants += 1
        }
      }

      generated += 1
    }

    console.log(
      `Generated product SEO pages: ${Math.min(start + batch.length, products.length)}/${products.length}`
    )
  }

  console.log(`Generated ${generatedVariants} static variant HTML pages.`)
  return generated
}

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

async function fetchLandingInventory() {
    const response = await fetch(apiBase+'/store/landings', {signal:AbortSignal.timeout(20000)})
    if (!response.ok) throw new Error('Landing inventory unavailable: '+response.status)
    return response.json()
}

await fetchProducts()

products.sort((a, b) => a.path.localeCompare(b.path))

const distIndex = resolve('dist/index.html')
let generatedPages = 0
let template = null

try {
  template = removeHomepageOrganizationSchema(
    removeHomeIntroduction(await readFile(distIndex, 'utf8'))
  )
} catch (error) {
  if (error.code !== 'ENOENT') throw error

  console.log('No dist/index.html found. Sitemap generated; product HTML generation skipped.')
}

if (template) {
  const pinned=template.match(/<meta name="southwest-seo-source" content="([a-f0-9]{64})"/)
  if (pinned && pinned[1] !== sourceIdentity()) throw new Error('Active storefront requires a different SEO source revision')
  if (invalidActiveRecords) throw new Error('Cannot generate a complete public listing with invalid product URLs')
  let entities
  if (template.includes(landingMarker)) {
    entities = await fetchLandingInventory()
    const links = new Map(entities.data.map(e=>[e.kind+':'+e.id,landingPath(e)]))
    for (const product of products) for (const kind of ['brand','category']) {
      const path = links.get(kind+':'+product[kind+'_id'])
      if (path) product[kind+'_path'] = path
    }
  }
  generatedPages = await generateProductPages(template)
  if (strictRefresh && !products.length) throw new Error('Empty refresh catalog')
  await writeShopPages(template, products, resolve('dist'), listingOffers)
  if (template.includes(landingMarker)) {
    for (const path of await writeLandings(template,entities,products,listingOffers,resolve('dist'),process.env.VITE_MEDIA_URL || env.VITE_MEDIA_URL || 'https://api.southwest.lk')) urls.add(path)
  }
  {
    const links = new Map()
    for (const product of products) {
      if (listingOffers.get(product.path)?.offers?.availability !== 'https://schema.org/InStock') continue
      if (product.category_path && urls.has(product.category_path) && product.category) links.set(product.category_path, product.category)
      if (product.brand_path && urls.has(product.brand_path) && product.brand) links.set(product.brand_path, product.brand)
      if (links.size < 12 && product.item_name) links.set(product.path, product.item_name)
      if (links.size >= 12) break
    }
    const highlights = [...links].slice(0, 12)
    if (strictRefresh) {
      await writeFile(resolve('dist/home-catalogue.json'), JSON.stringify(highlights), 'utf8')
    } else {
      await writeHomepageOrganizationSchema(resolve('dist/index.html'), highlights)
    }
  }
}

if (!template) {
  const source = await readFile(resolve('index.html'),'utf8').catch(error=>{
    if (error.code === 'ENOENT') return ''
    throw error
  })
  if (source.includes(landingMarker)) {
    const {groups}=groupLandings(await fetchLandingInventory(),products)
    for (const [path,members] of groups) if (members.length) urls.add(path)
  }
}

const sitemapBody = [...urls].sort((a, b) => a.localeCompare(b))
  .map(path => `  <url><loc>${xmlEscape(`${SITE_URL}${path}`)}</loc></url>`)
  .join('\n')

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapBody}\n</urlset>\n`

await mkdir(resolve('public'), { recursive: true })
await writeFile(resolve('public/sitemap.xml'), sitemap, 'utf8')

if (template) await writeFile(resolve('dist/sitemap.xml'), sitemap, 'utf8')

console.log(`Sitemap contains ${urls.size} URLs.`)
console.log(`Generated ${generatedPages} static product HTML pages.`)
