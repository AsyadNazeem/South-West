// Catalog responses before COD overrides supplied only selling_price.
export function priceCents(value) {
  if (!['number','string'].includes(typeof value) || !/^\d+(?:\.\d{1,2})?$/.test(String(value))) return null
  const cents = Math.round(Number(value)*100)
  return Number.isSafeInteger(cents) ? cents : null
}
export function codOffer(variant) {
  if (!variant || [false,0,'0'].includes(variant.is_active) || (variant.currency && variant.currency !== 'LKR')) return null
  const final = priceCents(variant.selling_price)
  if (!final || (variant.payment_prices != null && priceCents(variant.payment_prices.cash) !== final)) return null
  const original = 'original_price' in variant ? priceCents(variant.original_price) : final
  if (original === null || original < final ||
      ('discount_amount' in variant && priceCents(variant.discount_amount) !== original-final)) return null
  return {price:final/100,original:original/100,discount:(original-final)/100}
}
