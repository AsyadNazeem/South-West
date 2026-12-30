import { readonly, shallowRef } from 'vue'

const prefix = 'southwestComboWishlist:'

function storageKey() {
  try {
    if (!sessionStorage.getItem('customerToken')) return null
    const customer = JSON.parse(sessionStorage.getItem('customerProfile') ?? 'null')
    const id = String(customer?.id ?? '')
    return /^[1-9][0-9]*$/.test(id) ? prefix + id : null
  } catch {
    return null
  }
}
const saved = shallowRef([])
const validSlug = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)

function read(key = storageKey()) {
  if (!key) return []
  try {
    const entries = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(entries) ? entries.filter(entry => validSlug(entry?.slug) && typeof entry.name === 'string') : []
  } catch {
    return []
  }
}

if (typeof window !== 'undefined') {
  saved.value = read()
  window.addEventListener('customer-auth-changed', () => { saved.value = read() })
  window.addEventListener('storage', event => {
    if (event.key === storageKey() || event.key === null) saved.value = read()
  })
}

export const savedCombos = readonly(saved)

export function toggleSavedCombo(offer) {
  if (!validSlug(offer?.slug) || typeof offer.name !== 'string') return false
  const key = storageKey()
  if (!key) return false
  const current = read(key)
  const exists = current.some(entry => entry.slug === offer.slug)
  const next = exists
    ? current.filter(entry => entry.slug !== offer.slug)
    : [{ slug: offer.slug, name: offer.name, cover_image: offer.cover_image }, ...current]
  try {
    localStorage.setItem(key, JSON.stringify(next))
    saved.value = next
    return true
  } catch {
    return false
  }
}
