export function comboListingQuery(query) {
  return {
    search: typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '',
    sort: ['price-asc', 'price-desc'].includes(query.sort) ? query.sort : 'newest',
    page: typeof query.p === 'string' && /^(?:[1-9][0-9]?|100)$/.test(query.p) ? Number(query.p) : 1
  }
}

const lkr = new Intl.NumberFormat('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function comboPrice(offer) {
  const amount = offer.available ? offer.available_from_price : offer.minimum_configured_price
  const maximum = offer.available ? offer.available_maximum_price : offer.maximum_configured_price
  const price = amount == null ? '' : 'Rs. ' + lkr.format(Number(amount))
  return amount !== maximum && price ? 'From ' + price : price
}

export function comboComparison(offer) {
  return offer.available && offer.savings_amount && offer.standalone_comparison_price
    ? {
        reference: 'Rs. ' + lkr.format(Number(offer.standalone_comparison_price)),
        savings: 'Save Rs. ' + lkr.format(Number(offer.savings_amount))
      }
    : null
}

export function formatComboAmount(value) {
  return 'Rs. ' + lkr.format(value)
}
