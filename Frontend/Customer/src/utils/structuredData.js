import { normalizeAttributes, variantColors } from './variantSelection.js'
import { isActiveVariant } from './variantUrl.js'

const SITE_URL = 'https://southwest.lk'

export function setStructuredData(key, value) {
  const id = `southwest-jsonld-${key}`
  let script = document.getElementById(id)
  if (!value) {
    script?.remove()
    return
  }
  if (!script) {
    script = document.createElement('script')
    script.id = id
    script.type = 'application/ld+json'
    document.head.appendChild(script)
  }
  script.textContent = JSON.stringify(value)
}

export function merchantReturnPolicySchema() {
  return {
    '@type': 'MerchantReturnPolicy',
    applicableCountry: 'LK',
    returnPolicyCategory:
      'https://schema.org/MerchantReturnNotPermitted',
    merchantReturnLink: `${SITE_URL}/returns`,
  }
}

export function organizationSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'South West',
    url: SITE_URL,
    logo: `${SITE_URL}/SWLogo.webp`,
    hasMerchantReturnPolicy: merchantReturnPolicySchema(),
  }
}

export function websiteSchema() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'South West',
    url: SITE_URL,
  }
}

function catalogText(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  return text.length <= 200 && !/[<>\u0000-\u001f\u007f]/.test(text) &&
    !/^(?:default|not specified|unknown|n\/a|none|null|undefined|-)$/i.test(text) ? text : ''
}

function variantId(variant) {
  const id = variant?.id
  return (typeof id === 'string' || Number.isSafeInteger(id)) &&
    /^[1-9][0-9]{0,19}$/.test(String(id)) ? String(id) : ''
}

function variantDimensions(variant) {
  const result = {}
  const attributes = normalizeAttributes(variant?.attributes)
  const colors = variantColors(variant).map(color => catalogText(color.name)).filter(Boolean)
  if (colors.length) result.color = colors.join(' and ')
  for (const key of ['size', 'material', 'pattern']) {
    const matches = Object.entries(attributes).filter(([name]) => name.trim().toLowerCase() === key)
    if (matches.length === 1 && catalogText(matches[0][1])) result[key] = catalogText(matches[0][1])
  }
  return result
}

function variantGroup(product, variants, canonicalUrl) {
  const active = Array.isArray(variants) ? variants.filter(isActiveVariant) : []
  const id = variantId(product)
  if (!id || active.length < 2) return null
  const ids = active.map(variantId)
  const skus = active.map(v => catalogText(v.variant_sku))
  if (ids.some(v => !v) || skus.some(v => !v) ||
      new Set(ids).size !== active.length || new Set(skus).size !== active.length) return null
  const dimensions = active.map(variantDimensions)
  const varies = ['color', 'size', 'material', 'pattern'].filter(key =>
    dimensions.every(d => d[key]) && new Set(dimensions.map(d => d[key].toLowerCase())).size > 1)
  if (!varies.length || new Set(dimensions.map(d => JSON.stringify(varies.map(k => d[k].toLowerCase())))).size !== active.length) return null
  return {
    '@type': 'ProductGroup',
    '@id': `${canonicalUrl}#product-group`,
    name: String(product.item_name || product.name || product.product_name).trim(),
    url: canonicalUrl,
    productGroupID: `sw-p-${id}`,
    variesBy: varies.map(key => `https://schema.org/${key}`),
  }
}

export function productSchema(product, path, image, selectedVariant = null, variants = product?.variants) {
  const name = String(
    product?.item_name || product?.name || product?.product_name || ''
  ).trim()

  if (selectedVariant && !isActiveVariant(selectedVariant)) return null
  const id = variantId(selectedVariant)
  if (selectedVariant?.id != null && !id) return null
  if (id && Array.isArray(variants)) {
    const matches = variants.filter(v => isActiveVariant(v) && variantId(v) === id)
    if (matches.length !== 1 || matches[0] !== selectedVariant) return null
  }
  const priceSource = selectedVariant || product
  const priceKeys = selectedVariant
    ? ['selling_price', 'price', 'unit_price', 'sale_price']
    : ['price', 'selling_price']

  let rawPrice = null

  for (const key of priceKeys) {
    const value = priceSource?.[key]

    if (value === null || value === undefined || value === '') continue

    const numericValue = Number(value)

    if (Number.isFinite(numericValue)) {
      rawPrice = numericValue
      break
    }
  }

  const price = Number(rawPrice)
  const productPath = String(path || '')

  let canonicalUrl
  let imageUrl

  try {
    canonicalUrl = new URL(productPath, SITE_URL)
    imageUrl = new URL(String(image || ''), SITE_URL)
  } catch {
    return null
  }

  if (
    !product ||
    !name ||
    rawPrice == null ||
    !Number.isFinite(price) ||
    price <= 0
  ) return null

  if (
    canonicalUrl.origin !== SITE_URL ||
    canonicalUrl.search ||
    canonicalUrl.hash ||
    !/^\/product\/[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(canonicalUrl.pathname)
  ) return null

  if (
    imageUrl.protocol !== 'https:' ||
    imageUrl.username ||
    imageUrl.password ||
    imageUrl.pathname === '/'
  ) return null

  const stockSource = selectedVariant || product

  const stockKeys = [
    'available_quantity',
    'stock_quantity',
    'available_stock',
    'quantity_in_stock'
  ]

  let stockQuantity = NaN

  for (const key of stockKeys) {
    const value = stockSource?.[key]

    if (value === null || value === undefined || value === '') continue

    const numericValue = Number(value)

    if (Number.isFinite(numericValue)) {
      stockQuantity = numericValue
      break
    }
  }

  const inStock =
    stockSource?.is_active !== false &&
    stockSource?.in_stock !== false &&
    Number.isFinite(stockQuantity) &&
    stockQuantity > 0

  const brandName = String(
    product.brand_name ||
    (typeof product.brand === 'string'
      ? product.brand
      : product.brand?.name) ||
    ''
  ).trim()

  const variantUrl = new URL(canonicalUrl.href)
  if (id) variantUrl.searchParams.set('variant', id)
  const variantName = id ? catalogText(selectedVariant.variant_name) : ''
  const sku = id ? catalogText(selectedVariant.variant_sku) : (product.item_code || product.sku)
  const group = id ? variantGroup(product, variants, canonicalUrl.href) : null
  const condition = catalogText(product.condition).toLowerCase()
  const conditionType = { new: 'NewCondition', used: 'UsedCondition', refurbished: 'RefurbishedCondition' }[condition]
  const offer = {
    '@type': 'Offer',
    priceCurrency: 'LKR',
    price: price.toFixed(2),
    url: variantUrl.href,
    ...(conditionType ? { itemCondition: `https://schema.org/${conditionType}` } : {}),
    ...(
      Number.isFinite(stockQuantity) ||
      stockSource?.is_active === false ||
      stockSource?.in_stock === false
        ? {
            availability: inStock
              ? 'https://schema.org/InStock'
              : 'https://schema.org/OutOfStock'
          }
        : {}
    )
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: variantName && !name.toLowerCase().includes(variantName.toLowerCase()) ? `${name} (${variantName})` : name,
    ...(id ? { url: variantUrl.href, '@id': `${variantUrl.href}#product`, ...variantDimensions(selectedVariant) } : {}),
    ...(group ? { inProductGroupWithID: group.productGroupID, isVariantOf: group } : {}),
    description: String(product.description || '')
      .replace(/<[^>]*>/g, ' ')
      .trim()
      .slice(0, 5000) || undefined,
    image: imageUrl.href,
    sku: sku || undefined,
    brand: brandName
      ? {
          '@type': 'Brand',
          name: brandName
        }
      : undefined,
    offers: offer
  }
}
export function breadcrumbSchema(entries) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: entries.map((entry, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: entry.name,
      item: `${SITE_URL}${entry.path}`,
    })),
  }
}

export function itemListSchema(items) {
  const validItems = items.filter((item) => {
    try {
      const url = new URL(String(item?.path || ''), SITE_URL)
      return url.origin === SITE_URL && /^\/product\/[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(url.pathname) && Boolean(String(item?.name || '').trim())
    } catch {
      return false
    }
  })
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: validItems.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      url: `${SITE_URL}${item.path}`,
      name: item.name,
    })),
  }
}
