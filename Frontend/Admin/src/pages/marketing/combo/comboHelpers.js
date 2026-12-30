export const listPath = '/admin/marketing/combo-offers'
export const detailPath = id => `${listPath}/${id}`
export const editPath = id => `${detailPath(id)}/edit`
export const same = (a, b) => String(a) === String(b)
export const money = value => value == null || value === '' ? '—' : new Intl.NumberFormat('en-LK', {
  style: 'currency', currency: 'LKR', currencyDisplay: 'code'
}).format(value)
export const when = value => value ? new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Colombo'
}).format(new Date(value)) : '—'
export const pricePattern = /^\d{1,13}(?:\.\d{1,2})?$/
export const errorText = error => error?.response?.data?.message || 'The request could not be completed. Try again.'
export const isConflict = error => error?.response?.data?.code === 'STALE_COMBO_REVISION'

export const eligible = component => (component.eligibleVariants || []).filter(row =>
  component.item?.is_active && row.is_enabled && row.variant?.is_active && same(row.variant.item_id, component.item_id)
)

export function selectionsFor(components, preferred = {}) {
  return components.flatMap(component => {
    const options = eligible(component)
    const selected = options.find(row => same(row.variant_id, preferred[component.id]))
      ?? options.find(row => row.variant.is_default) ?? options[0]
    return selected ? [{ component_id: component.id, variant_id: selected.variant_id }] : []
  })
}

export function move(rows, index, shift) {
  if (index < 0 || index >= rows.length || index + shift < 0 || index + shift >= rows.length) return rows
  const result = [...rows]
  const [row] = result.splice(index, 1)
  result.splice(index + shift, 0, row)
  return result
}

export function savingsPercent(preview) {
  const original = Number(preview?.standalone_comparison_price)
  const savings = Number(preview?.savings)
  return original > 0 && savings > 0 ? new Intl.NumberFormat('en', {
    style: 'percent', maximumFractionDigits: 1
  }).format(savings / original) : null
}

export function catalogImage(record, base = '') {
  const image = record?.images?.[0]
  const value = image?.url || (image?.file_path ? `/uploads/${image.file_path}` : '')
  if (!value || !/^(https?:\/\/|\/uploads\/)/i.test(value)) return null
  return value.startsWith('/') ? base.replace(/\/api\/?$/, '').replace(/\/$/, '') + value : value
}

export function imageError(file) {
  if (!['image/jpeg', 'image/png'].includes(file.type)) return 'Choose a JPG or PNG image.'
  if (!file.size || file.size > 5 * 1024 * 1024) return 'Choose an image no larger than 5 MiB.'
  return ''
}
