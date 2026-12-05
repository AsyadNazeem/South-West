import { isActiveVariant } from '../src/utils/variantUrl.js'

// Internal build artifacts, not public landing URLs or sitemap entries.
export function variantSnapshotEntries(product, variants) {
  if (!Array.isArray(variants)) throw new Error('Variant snapshot inventory unavailable')
  const path = product?.path
  if (typeof path !== 'string' || !/^\/product\/[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(path) || path.length > 237) {
    throw new Error('Invalid variant snapshot parent path')
  }
  const seen = new Set()
  return variants.filter(isActiveVariant).map(variant => {
    const id = variant.id
    if (!(typeof id === 'string' || Number.isSafeInteger(id)) || !/^[1-9][0-9]{0,19}$/.test(String(id)) || seen.has(String(id))) {
      throw new Error('Invalid or duplicate variant snapshot ID: ' + path)
    }
    seen.add(String(id))
    return { variant, file: `product-variants/${path.slice('/product/'.length)}/${id}.html` }
  })
}
