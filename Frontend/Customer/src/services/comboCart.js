import { ref } from 'vue'
import api from './api'
import { getCombo, previewComboConfiguration } from './comboCatalogue'

const root = '/store/combo-offers/cart/'
const marker = 'guestComboCart'
const tokenKey = 'guestCheckoutToken'
export const comboCartCount = ref(0)

export function hasPendingGuestCombos() {
  const token = sessionStorage.getItem(tokenKey)
  return Boolean(token && sessionStorage.getItem(marker) === token)
}

export function cartMode(forceGuest = false) {
  return !forceGuest && sessionStorage.getItem('customerToken') ? 'customer' : 'guest'
}

export async function comboCartRequest(method, { mode = cartMode(), key, data, signal, quantityOnly } = {}) {
  const token = sessionStorage.getItem(tokenKey)
  const headers = mode === 'guest' && token ? { 'x-guest-checkout-token': token } : {}
  const url = root + mode + (key ? '/' + encodeURIComponent(key) : '') + (quantityOnly ? '/quantity' : '')
  let response
  try {
    response = await api.request({ method, url, headers, data, signal })
  } catch (error) {
    if (mode !== 'guest' || method !== 'post' || !token || sessionStorage.getItem(tokenKey) !== token ||
      error.response?.status !== 401 || hasPendingGuestCombos()) throw error
    sessionStorage.removeItem(tokenKey)
    response = await api.request({ method, url, data, signal })
  }
  if (signal?.aborted) return response.data.data
  if (mode === 'guest' && response.data.token) sessionStorage.setItem(tokenKey, response.data.token)
  if (mode === 'guest') {
    const activeToken = sessionStorage.getItem(tokenKey)
    if (activeToken && response.data.data.lines.length) sessionStorage.setItem(marker, activeToken)
    else if (hasPendingGuestCombos()) sessionStorage.removeItem(marker)
  }
  comboCartCount.value = response.data.data.lines.length ? response.data.data.count : 0
  return response.data.data
}

export async function mergePendingGuestCombos() {
  if (!hasPendingGuestCombos() || cartMode() !== 'customer') return
  const token = sessionStorage.getItem(tokenKey)
  const response = await api.post(root + 'customer/merge-guest', undefined, { headers: { 'x-guest-checkout-token': token } })
  if (sessionStorage.getItem(tokenKey) === token) sessionStorage.removeItem(tokenKey)
  if (sessionStorage.getItem(marker) === token) sessionStorage.removeItem(marker)
  comboCartCount.value = response.data.data?.lines.length ? response.data.data.count : 0
}

export async function startComboCheckout(data, mode = cartMode()) {
  const response = await api.post('/store/combo-offers/checkout/' + mode, data)
  return response.data.checkout_url
}

// The list payload does not expose component IDs. Resolve fixed selections
// from the current configuration and let the cart endpoint revalidate them.
export async function addFixedComboToCart(offer) {
  if (offer.requires_configuration !== false) return null
  const detail = await getCombo(offer.slug)
  if (detail.requires_configuration !== false) return null
  if (!detail.available || !detail.cart_enabled) throw new Error('This combo is no longer available.')
  const preview = await previewComboConfiguration(detail.slug, {
    revision: detail.revision, selections: [], quantity: 1, confirm: false,
  })
  if (!preview.components?.length || preview.components.some(component => component.variants.length !== 1)) return null
  const selections = preview.components.map(component => ({
    component_id: component.id,
    variant_id: component.variants[0].id,
  }))
  const input = { revision: preview.revision, selections, quantity: 1 }
  const confirmed = await previewComboConfiguration(detail.slug, { ...input, confirm: true })
  if (!confirmed.complete || !confirmed.available) throw new Error('This combo is no longer available.')
  await comboCartRequest('post', { data: { slug: detail.slug, ...input } })
  return confirmed
}
