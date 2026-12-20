import { configuredPixel, externalMatchingEnabled, metaCommerce, sendMetaEvent, stopMetaPixel, validExternalGrant } from './metaPixel.js'
import { campaignKeys as CAMPAIGN_KEYS, parseShopPage } from '../utils/shopPagination.js'

const MEASUREMENT_ID = import.meta.env?.VITE_GA_MEASUREMENT_ID
const GTM_CONTAINER_ID = import.meta.env?.VITE_GTM_CONTAINER_ID ?? 'GTM-WVVWN69R'
export const analyticsConfigured = Boolean(GTM_CONTAINER_ID || MEASUREMENT_ID)
const CONSENT_KEY = 'southwestAnalyticsConsentV2'
const ADVERTISING_KEY = 'southwestAdvertisingConsent'
const googleAdvertisingDenied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }
let currentPage
let googlePage
let metaPage
let lastPagePath
const CAMPAIGN_KEY = 'southwestCampaign'

const PUBLIC_PATHS = new Set(['/', '/shop', '/offers', '/categories', '/brands', '/about', '/contact', '/faq', '/shipping', '/returns', '/privacy-policy', '/terms'])
let initialized = false

// Keep analytics disabled for the lifetime of an invitation
// document, even after its private URL fragment is removed.
export const isPrivateAnalyticsDocument =
  typeof window !== 'undefined' && (
    /^\/reset-password\/?$/.test(window.location.pathname) ||
    new URLSearchParams(
      window.location.hash.slice(1)
    ).has('review-token')
  )

// A tag manager runs in the top-level document. Keep it out of documents
// that carry private URL state, including after the router removes that state.
export function privateGoogleUrl(url) {
  return /^\/(?:account|auth|guest-orders|login|register|set-password|verify-email|forgot-password|reset-password|payment-result)(?:\/|$)/.test(url.pathname) ||
    /^\/checkout\//.test(url.pathname) ||
    Boolean(url.hash) ||
    [...url.searchParams].some(([key, value]) =>
      !(CAMPAIGN_KEYS.includes(key) && safeCampaignValue(value, key) &&
        /^[a-zA-Z0-9_-]{1,100}$/.test(value)) &&
      !(key === 'variant' && url.pathname.startsWith('/product/') && /^[1-9]\d{0,19}$/.test(value)))
}

const googlePrivateDocument = typeof window !== 'undefined' && privateGoogleUrl(new URL(window.location.href))

export function isolateGoogleNavigation(href) {
  if (!initialized || !href.startsWith('/') || href.startsWith('//')) return false
  const destination = new URL(href, window.location.origin)
  if (destination.origin !== window.location.origin || !privateGoogleUrl(destination)) return false
  window.location.assign(destination.href)
  return true
}

function getStorage(storageName) {
  try {
    return globalThis[storageName] || null
  } catch {
    return null
  }
}

export function hasAnalyticsConsent() {
  try { return getStorage('localStorage')?.getItem(CONSENT_KEY) === 'accepted' } catch { return false }
}

export function getAnalyticsChoice() {
  try { return getStorage('localStorage')?.getItem(CONSENT_KEY) || '' } catch { return 'rejected' }
}

function updateGoogleConsent(value) {
  if (initialized && typeof window !== 'undefined' && typeof window.gtag === 'function') {
    try {
      window.gtag('consent', 'update', { analytics_storage: value, ...googleAdvertisingDenied })
    } catch { /* A failed Google tag must not block other providers. */ }
  }
}

export function setAnalyticsConsent(accepted) {
  const storage = getStorage('localStorage')
  if (!accepted) {
    try { storage?.setItem(CONSENT_KEY, 'rejected') } catch { /* storage may be unavailable */ }
    updateGoogleConsent('denied')
    return
  }

  try {
    storage?.setItem(CONSENT_KEY, 'accepted')
    if (storage?.getItem(CONSENT_KEY) === 'accepted') {
      initializeAnalytics()
      updateGoogleConsent('granted')
      return
    }
  } catch { /* storage may be unavailable */ }
  updateGoogleConsent('denied')
}

export function advertisingConsent() {
  try { return getStorage('localStorage')?.getItem(ADVERTISING_KEY) || '' } catch { return '' }
}

const acceptedPrefix = 'accepted:'
const readGrant = choice => choice.slice(acceptedPrefix.length)

export function advertisingChoiceNeedsUpdate(choice = advertisingConsent()) {
  return externalMatchingEnabled() && choice.startsWith(acceptedPrefix) &&
    (!validExternalGrant(readGrant(choice)) || (registrationChoice === choice && registrationNeedsChoice))
}

function advertisingAllowed() {
  const choice = advertisingConsent()
  return !isPrivateAnalyticsDocument && Boolean(configuredPixel()) &&
    choice.startsWith(acceptedPrefix) && !advertisingChoiceNeedsUpdate(choice)
}

export function metaAllowed() {
  if (!advertisingAllowed()) return false
  return !externalMatchingEnabled() ||
    (activeServerGrant?.grant === readGrant(advertisingConsent()) && activeServerGrant.expiresAt > Date.now())
}

function sendAdvertisingEvent(name, data, eventId) {
  const choice = advertisingConsent()
  const grant = externalMatchingEnabled() ? readGrant(choice) : undefined
  return sendMetaEvent(name, data, () => metaAllowed() && advertisingConsent() === choice, eventId, grant)
}

let activeServerGrant
let leaseTimer
let registrationChoice
let registrationAttempts = 0
let registrationTimer
let registrationInFlight
let registrationNeedsChoice
const revokePrefix = 'southwestMetaRevoke:'
const revocations = new Set()

async function updateServerAdvertisingGrant(choice, accepted) {
  const grant = choice.slice('accepted:'.length)
  if ((accepted && !configuredPixel()) || globalThis.location?.origin !== 'https://southwest.lk' ||
      !/^[a-f0-9-]{36}:\d{13}$/i.test(grant)) return { terminal: true }
  try {
    const api = new URL(import.meta.env.VITE_API_URL)
    if (api.origin !== 'https://api.southwest.lk' || api.pathname.replace(/\/$/, '') !== '/api') return { terminal: true }
    const response = await fetch(new URL('/api/meta-advertising-consent', api), {
      method: 'POST', credentials: 'omit', redirect: 'error', keepalive: !accepted,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant, accepted }),
      signal: AbortSignal.timeout(1500),
    })
    if (!accepted && [204, 400].includes(response.status)) return { terminal: true }
    if (accepted && response.ok) {
      const expiresAt = Date.parse((await response.json()).expiresAt)
      if (expiresAt > Date.now()) return { grant, expiresAt }
    }
    return { needsChoice: accepted && response.status === 409, terminal: response.status >= 400 && response.status < 500 && response.status !== 429 }
  } catch {
    return { terminal: false }
  }
}

async function revokeAdvertisingGrant(choice) {
  if (!choice?.startsWith('accepted:') || revocations.has(choice)) return
  const storage = getStorage('localStorage')
  const key = revokePrefix + choice
  try { storage?.setItem(key, '1') } catch { /* Retry in this tab when possible. */ }
  revocations.add(choice)
  try {
    for (const delay of [0, 1000, 4000, 16000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay))
      if ((await updateServerAdvertisingGrant(choice, false)).terminal) {
        try { storage?.removeItem(key) } catch { /* Storage may be unavailable. */ }
        break
      }
    }
  } finally {
    revocations.delete(choice)
  }
}

function retryPendingRevocations() {
  const storage = getStorage('localStorage')
  try {
    for (const key of Object.keys(storage ?? {})) {
      if (key.startsWith(revokePrefix)) void revokeAdvertisingGrant(key.slice(revokePrefix.length))
    }
  } catch { /* Storage may be unavailable. */ }
}

function refreshServerAdvertisingGrant() {
  const choice = advertisingConsent()
  if (choice !== registrationChoice) {
    stopMetaPixel()
    clearTimeout(leaseTimer)
    if (externalMatchingEnabled()) metaPage = undefined
    clearTimeout(registrationTimer)
    registrationTimer = undefined
    registrationChoice = choice
    registrationAttempts = 0
    registrationNeedsChoice = false
    activeServerGrant = undefined
  }
  if (!advertisingAllowed() || registrationTimer || registrationInFlight === choice || registrationAttempts >= 5) return
  if (activeServerGrant?.expiresAt > Date.now() + 60 * 60 * 1000) return
  registrationInFlight = choice
  void updateServerAdvertisingGrant(choice, true).then(result => {
    if (registrationInFlight === choice) registrationInFlight = undefined
    if (choice !== advertisingConsent() || !advertisingAllowed()) return
    if (result.grant) {
      activeServerGrant = result
      registrationAttempts = 0
      if (externalMatchingEnabled()) {
        clearTimeout(leaseTimer)
        leaseTimer = setTimeout(() => {
          if (!metaAllowed()) {
            stopMetaPixel()
            metaPage = undefined
          }
        }, Math.max(0, result.expiresAt - Date.now()))
        leaseTimer.unref?.()
      }
    } else {
      registrationNeedsChoice = Boolean(result.needsChoice)
      if (externalMatchingEnabled() && registrationNeedsChoice) stopMetaPixel()
      registrationAttempts = result.terminal ? 5 : registrationAttempts + 1
    }
    if (registrationAttempts >= 5) return
    const delay = result.grant
      ? Math.max(1000, Math.min(
          result.expiresAt - Date.now(),
          Math.max(60 * 60 * 1000, result.expiresAt - Date.now() - 60 * 60 * 1000)
        ))
      : Math.min(30000, 1000 * 2 ** (registrationAttempts - 1))
    registrationTimer = setTimeout(() => {
      registrationTimer = undefined
      refreshServerAdvertisingGrant()
    }, delay)
    registrationTimer.unref?.()
    if (result.grant && externalMatchingEnabled() && currentPage) trackPageView(currentPage)
  })
}

export function purchaseAdvertisingHeaders(choice) {
  return metaAllowed() && choice === advertisingConsent() &&
    activeServerGrant?.grant === choice.slice('accepted:'.length) && activeServerGrant.expiresAt > Date.now()
    ? { 'X-Meta-Advertising-Grant': activeServerGrant.grant } : {}
}

function newAdvertisingGrant() {
  const uuid = globalThis.crypto.randomUUID()
  const versioned = externalMatchingEnabled() ? uuid.slice(0, 14) + '8' + uuid.slice(15) : uuid
  return versioned + ':' + Date.now()
}

export function setCookiePreferences(analytics, advertising) {
  try {
    const storage = getStorage('localStorage')
    const previous = advertisingConsent()
    const issuedAt = Number(previous.split(':')[2])
    const reusable = /^accepted:[a-f0-9-]{36}:\d{13}$/i.test(previous) &&
      Date.now() < issuedAt + 30 * 24 * 60 * 60 * 1000 &&
      !(registrationChoice === previous && registrationNeedsChoice) && !advertisingChoiceNeedsUpdate(previous)
    const choice = advertising
      ? (reusable ? previous : acceptedPrefix + newAdvertisingGrant())
      : 'rejected'
    storage?.setItem(ADVERTISING_KEY, choice)
    if (previous !== choice) void revokeAdvertisingGrant(previous)
  } catch { /* Optional tracking fails closed. */ }
  setAnalyticsConsent(analytics)
  syncConsent()
}

export function syncConsent() {
  try {
    if (!hasAnalyticsConsent()) {
      updateGoogleConsent('denied')
      try { getStorage('sessionStorage')?.removeItem(CAMPAIGN_KEY) } catch { /* Storage may be unavailable. */ }
    } else updateGoogleConsent('granted')
    refreshServerAdvertisingGrant()
    if (!metaAllowed()) stopMetaPixel()
    if (currentPage) trackPageView(currentPage)
  } catch { /* A provider must never interrupt the storefront. */ }
}

if (typeof window !== 'undefined') {
  const resume = () => {
    retryPendingRevocations()
    syncConsent()
  }
  window.addEventListener?.('pageshow', resume)
  window.addEventListener?.('online', resume)
  window.addEventListener?.('storage', event => {
    if (event.key === ADVERTISING_KEY && event.oldValue !== advertisingConsent()) {
      void revokeAdvertisingGrant(event.oldValue)
    }
    if (!event.key || [CONSENT_KEY, ADVERTISING_KEY].includes(event.key)) syncConsent()
  })
}

export function trackMetaCommerce(name, items, total, eventId) {
  const payload = metaCommerce(items, total)
  return payload ? sendAdvertisingEvent(name, payload, eventId) : false
}

export function trackRegistration() {
  return sendAdvertisingEvent('CompleteRegistration', {})
}

export function trackSearch(term) {
  // Record the action without free text. Names and addresses cannot reliably
  // be distinguished from catalogue searches, even after format checks.
  if (typeof term !== 'string' || !term.trim() || term.length > 100 ||
      /@|https?:|[/\\]|(?:\d[ .()+-]*){8,}|[a-f0-9]{24,}|password|token|secret/i.test(term)) return false
  return sendAdvertisingEvent('Search', {})
}

export function trackMetaOnce(name, identity, items, value, persistent = false, sharedEventId) {
  if (!metaAllowed() || !identity) return false
  const key = analyticsStorageKey('southwestMetaQueued', name, identity)
  const storage = getStorage(persistent ? 'localStorage' : 'sessionStorage')
  try {
    if (!storage || storage.getItem(key)) return false
    const eventId = name === 'Purchase' ? (sharedEventId || globalThis.crypto?.randomUUID?.()) : undefined
    storage.setItem(key, 'reserved')
    if (!trackMetaCommerce(name, items, value, eventId)) {
      storage.removeItem(key)
      return false
    }
    storage.setItem(key, eventId ? `queued:${eventId}` : 'queued')
    return true
  } catch {
    return false
  }
}

function initializeAnalytics() {
  if (isPrivateAnalyticsDocument || googlePrivateDocument ||
      (typeof window !== 'undefined' && privateGoogleUrl(new URL(window.location.href)))) return
  if (!analyticsConfigured || !hasAnalyticsConsent() || typeof window === 'undefined' || typeof document === 'undefined') return

  if (!window.dataLayer) window.dataLayer = []
  if (typeof window.gtag !== 'function') {
    window.gtag = function gtag() { window.dataLayer.push(arguments) }
  }

  if (initialized) return

  initialized = true
  window.gtag('consent', 'default', { analytics_storage: 'denied', ...googleAdvertisingDenied })
  window.gtag('js', new Date())
  window.gtag('consent', 'update', { analytics_storage: 'granted', ...googleAdvertisingDenied })

  const useTagManager = Boolean(GTM_CONTAINER_ID)
  if (!useTagManager && MEASUREMENT_ID) {
    window.gtag('config', MEASUREMENT_ID, { send_page_view: false })
  }

  const scriptUrl = useTagManager
    ? `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(GTM_CONTAINER_ID)}`
    : `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(MEASUREMENT_ID)}`
  const existingScript = document.querySelector?.(`script[src="${scriptUrl}"]`)
  if (!existingScript) {
    if (useTagManager) {
      window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' })
    }
    const script = document.createElement('script')
    script.async = true
    script.src = scriptUrl
    document.head.appendChild(script)
  }
}

export function trackEvent(name, params = {}) {
  if (isPrivateAnalyticsDocument) return false
  try {
    if (typeof window !== 'undefined' && privateGoogleUrl(new URL(window.location.href))) return false
    initializeAnalytics()
    if (googlePrivateDocument || !initialized || !hasAnalyticsConsent() || typeof window === 'undefined' || typeof window.gtag !== 'function') return false
    window.gtag('event', name, params)
    return true
  } catch {
    return false
  }
}

function analyticsStorageKey(prefix, name, identity) {
  let hash = 2166136261
  let secondHash = 0x9e3779b9
  for (const character of String(identity)) {
    hash ^= character.charCodeAt(0)
    hash = Math.imul(hash, 16777619)
    secondHash = Math.imul(secondHash ^ character.charCodeAt(0), 0x5bd1e995)
  }
  return `${prefix}:${name}:${(hash >>> 0).toString(36)}${(secondHash >>> 0).toString(36)}`
}

export function trackEventOncePerSession(name, identity, params = {}) {
  if (!name || !identity || !hasAnalyticsConsent()) return false
  const storage = getStorage('sessionStorage')
  if (!storage) return false
  const key = analyticsStorageKey('southwestGa4Event', name, identity)

  try {
    const existing = storage.getItem(key)
    const recordedAt = Number(existing?.split(':').at(-1))
    if (existing && (!Number.isFinite(recordedAt) || Date.now() - recordedAt < 30 * 60 * 1000)) return false
    storage.setItem(key, `pending:${Date.now()}`)
  } catch {
    return false
  }

  if (!trackEvent(name, params)) {
    try { storage.removeItem(key) } catch { /* storage may be unavailable */ }
    return false
  }

  try { storage.setItem(key, String(Date.now())) } catch { /* pending marker still prevents a duplicate */ }
  return true
}

export function trackPurchaseOnce(orderIdentity, params = {}) {
  if (!orderIdentity || !hasAnalyticsConsent() || !Array.isArray(params.items) || !params.items.length) return false
  const storage = getStorage('localStorage')
  if (!storage) return false
  const key = analyticsStorageKey('southwestGa4Purchase', 'purchase', orderIdentity)
  const legacyKey = `southwestPurchaseTracked:${orderIdentity}`

  try {
    if (storage.getItem(key) || storage.getItem(legacyKey)) return false
    storage.setItem(key, 'pending')
  } catch {
    return false
  }

  // Order identifiers are used only as a local deduplication key; never send them to GA4.
  const safeParams = { ...params }
  delete safeParams.transaction_id
  delete safeParams.order_id
  delete safeParams.customer_id
  if (!trackEvent('purchase', safeParams)) {
    try { storage.removeItem(key) } catch { /* keep the reservation if it cannot be cleared */ }
    return false
  }

  try { storage.setItem(key, 'sent') } catch { /* pending marker still prevents a duplicate */ }
  return true
}

function safeCampaignValue(value, key) {
  const normalized = String(value || '').trim().slice(0, 200)
  if (key === 'gclid' || key === 'fbclid') {
    return /^[A-Za-z0-9_-]{1,200}$/.test(String(value || '')) ? value : ''
  }
  if (!normalized || /@|https?:\/\/|(?:\+?\d[\s().-]*){8,}|^[a-f\d]{32,}$/i.test(normalized)) return ''
  return normalized
}

export function trackPageView(route) {
  currentPage = route
  refreshServerAdvertisingGrant()
  const pagePath = String(route?.path || '')
  if (pagePath !== lastPagePath) {
    lastPagePath = pagePath
    googlePage = metaPage = undefined
  }
  if (!route || route.meta?.requiresCustomerAuth || route.meta?.noAnalytics) return
  const isProductPath = /^\/product\/[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pagePath)
  const numbered = pagePath.match(/^\/shop\/page\/([0-9]+)$/)
  const combo = /^\/combo-offers\/[a-z0-9-]+$/.test(pagePath)
  const landing = pagePath.match(/^\/(category|brand)\/[a-z0-9-]+(?:\/page\/[1-9]\d*)?$/)
  if (!PUBLIC_PATHS.has(pagePath) && pagePath !== '/combo-offers' && !isProductPath && !combo &&
      !landing && !(numbered && parseShopPage(numbered[1]) >= 2)) return

  // Dynamic route segments originate in the browser URL. A public-looking
  // route can contain a pasted token before the catalogue lookup succeeds.
  const metaPath = isProductPath ? '/product/:product' :
    combo ? '/combo-offers/:offer' : landing ? `/${landing[1]}/:collection` : pagePath
  if (metaPage !== pagePath && sendAdvertisingEvent('PageView', { page_path: metaPath })) metaPage = pagePath
  if (googlePage === pagePath) return

  const params = new URLSearchParams()
  for (const key of CAMPAIGN_KEYS) {
    const raw = route.query?.[key]
    const value = safeCampaignValue(Array.isArray(raw) ? raw[0] : raw, key)
    if (value) params.set(key, value)
  }
  const query = params.toString()
  const pageTitle = typeof document !== 'undefined' ? document.title : ''
  if (trackEvent('page_view', {
    page_title: String(pageTitle).slice(0, 200),
    page_location: `https://southwest.lk${pagePath}${query ? `?${query}` : ''}`,
  })) {
    googlePage = pagePath
    rememberCampaignParams(query)
  }
}

export function analyticsItem(product, quantity = 1) {
  const publicId = product?.public_id
  return {
    item_id: publicId == null ? undefined : String(publicId),
    item_name: String(product?.item_name ?? product?.name ?? product?.product_name ?? 'Product').slice(0, 200),
    item_brand: product?.brand_name || product?.brand?.name || undefined,
    item_category: product?.category_name || product?.category?.name || undefined,
    price: Number(product?.price ?? product?.selling_price) || 0,
    quantity: Number(quantity) || 1,
  }
}

export function trackProductView(product, priceOverride, variant) {
  const item = analyticsItem(product)
  if (variant?.variant_sku) item.item_variant = String(variant.variant_sku)
  if (Number.isFinite(Number(priceOverride)) && Number(priceOverride) > 0) item.price = Number(priceOverride)
  trackMetaCommerce('ViewContent', [metaProductItem(product, 1, priceOverride, variant)])
  trackEvent('view_item', { currency: 'LKR', value: item.price, items: [item] })
}

export function trackAddToCart(product, quantity = 1, priceOverride, variant) {
  const item = analyticsItem(product, quantity)
  if (variant?.variant_sku) item.item_variant = String(variant.variant_sku)
  if (Number.isFinite(Number(priceOverride)) && Number(priceOverride) > 0) item.price = Number(priceOverride)
  trackMetaCommerce('AddToCart', [metaProductItem(product, quantity, priceOverride, variant)])
  trackEvent('add_to_cart', { currency: 'LKR', value: item.price * item.quantity, items: [item] })
}

export function rememberCampaignParams(search) {
  if (!hasAnalyticsConsent() || isPrivateAnalyticsDocument || googlePrivateDocument) return
  const storage = getStorage('sessionStorage')
  if (!storage) return
  try {
    const params = new URLSearchParams(search || '')
    const campaign = {}
    for (const key of CAMPAIGN_KEYS) {
      const value = safeCampaignValue(params.get(key), key)
      if (value) campaign[key] = value
    }
    if (Object.keys(campaign).length) storage.setItem(CAMPAIGN_KEY, JSON.stringify(campaign))
  } catch { /* storage may be unavailable */ }
}

export function metaProductItem(product, quantity = 1, price, variant) {
  const variantId = variant?.id ?? variant?.variant_id ?? product?.variant_id
  return {
    item_id: product?.public_id,
    meta_id: /^[1-9]\d{0,19}$/.test(String(variantId ?? '')) ? `sw-v-${variantId}` : undefined,
    quantity,
    price: price ?? product?.price ?? product?.selling_price,
  }
}

export function metaComboItem(combo, quantity, price) {
  return { item_id: combo.reference ? `combo-${combo.reference}` : undefined, quantity, price }
}

const CARD_INTENT_MAX_AGE = 24 * 60 * 60 * 1000

export function rememberCardPurchase(orderId, items, consentAtSubmission, eventId) {
  if (!orderId || !metaAllowed() || consentAtSubmission !== advertisingConsent() || !metaCommerce(items)) return
  try {
    const storage = getStorage('localStorage')
    const key = analyticsStorageKey('southwestMetaCheckout', 'card', orderId)
    if (!storage?.getItem(key)) {
      storage?.setItem(key, JSON.stringify({
        expires: Date.now() + CARD_INTENT_MAX_AGE,
        consent: consentAtSubmission,
        items,
        eventId,
      }))
    }
  } catch { /* Payment must proceed even without analytics storage. */ }
}

export function trackVerifiedCardPurchase(status) {
  if (!status?.receipt || status.gatewayStatus !== 'confirmed' ||
      status.paymentStatus !== 'paid' || status.orderPaymentStatus !== 'paid' ||
      status.receipt.currency !== 'LKR' || !metaAllowed()) return false
  try {
    const storage = getStorage('localStorage')
    const key = analyticsStorageKey('southwestMetaCheckout', 'card', status.orderId)
    const intent = JSON.parse(storage?.getItem(key) ?? 'null')
    if (!intent) return false
    if (!(Date.now() < intent.expires) || intent.consent !== advertisingConsent()) {
      storage.removeItem(key)
      return false
    }
    const queued = trackMetaOnce('Purchase', status.orderId, intent.items, status.receipt.amount, true, intent.eventId)
    if (queued) storage.removeItem(key)
    return queued
  } catch {
    return false
  }
}
