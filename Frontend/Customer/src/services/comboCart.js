import { ref } from 'vue'
import api from './api'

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
