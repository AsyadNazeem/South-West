export const SHOP_PAGE_SIZE = 20
export function parseShopPage(value) {
  if (!/^[1-9]\d{0,3}$/.test(String(value)) || Number(value) > 5000) return null
  return Number(value)
}
export function shopPath(page) {
  if (!parseShopPage(page)) throw new RangeError('Invalid Shop page')
  return Number(page) === 1 ? '/shop' : '/shop/page/' + page
}

export const campaignKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid']

export function hasShopFilters(query) {
  return Object.keys(query).some(key => !campaignKeys.includes(key))
}

// Larger catalogs expose the current block and an entry point for each other block.
export function numberedShopPages(page, count) {
  if (!parseShopPage(page) || !parseShopPage(count) || page > count) return []
  const blockSize = Math.max(25, Math.ceil(Math.sqrt(count)))
  const first = page - (page - 1) % blockSize
  const pages = new Set([count])
  for (let n = 1; n <= count; n += blockSize) pages.add(n)
  for (let n = first; n < first + blockSize && n <= count; n++) pages.add(n)
  return [...pages].sort((a, b) => a - b)
}
