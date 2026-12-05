import { selectDefaultVariant } from './productOffer.js'

export function isActiveVariant(variant) {
  return Boolean(variant) && ![false, 0, '0'].includes(variant.is_active)
}

// Keep BIGINT identifiers as strings; never coerce a query value to Number.
export function resolveVariantSelection(variants, requested) {
  const active = Array.isArray(variants) ? variants.filter(isActiveVariant) : []
  if (typeof requested === 'string' && /^[1-9][0-9]{0,19}$/.test(requested)) {
    const matches = active.filter(variant =>
      (typeof variant.id === 'string' || Number.isSafeInteger(variant.id)) &&
      String(variant.id) === requested
    )
    if (matches.length === 1) return { variant: matches[0], invalid: false }
  }
  return { variant: selectDefaultVariant(active), invalid: requested !== undefined }
}
