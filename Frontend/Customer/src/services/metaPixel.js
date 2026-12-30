const origin = 'https://southwest.lk'
const events = new Set(['PageView', 'ViewContent', 'Search', 'AddToCart', 'AddToWishlist',
  'InitiateCheckout', 'AddPaymentInfo', 'CompleteRegistration', 'Purchase'])
let session
const grantSyntax = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:\d{13}$/

export function externalMatchingEnabled(env = import.meta.env) {
  return env?.VITE_META_CAPI_EXTERNAL_ID_ENABLED === 'true'
}

export function validExternalGrant(grant, now = Date.now()) {
  if (!grantSyntax.test(grant ?? '')) return false
  const issued = Number(grant.split(':')[1])
  return issued <= now + 60000 && issued + 30 * 86400000 > now
}

export async function deriveMetaExternalId(grant) {
  if (!validExternalGrant(grant)) return null
  const bytes = new TextEncoder().encode('southwest-meta-external-id-v1:' + grant)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function configuredPixel(env = import.meta.env, location = globalThis.location) {
  return env?.PROD && env.MODE === 'production' && env.VITE_META_PIXEL_ENABLED === 'true' &&
    location?.origin === origin && /^\d{5,30}$/.test(env.VITE_META_PIXEL_ID ?? '')
    ? env.VITE_META_PIXEL_ID : null
}

export function stopMetaPixel() {
  const previous = session
  session = undefined
  if (!previous) return
  clearTimeout(previous.expiry)
  previous.queue.length = 0
  previous.frame.remove()
}

function flush(state) {
  if (session !== state) return
  if (!state.allowed()) {
    stopMetaPixel()
    return
  }
  if (!state.ready || !state.initialized) return
  try {
    for (const message of state.queue.splice(0)) {
      if (session !== state || !state.allowed()) break
      state.frame.contentWindow.postMessage({
        ...message, ...(state.externalId && { externalId: state.externalId }),
      }, '*')
    }
  } catch {
    stopMetaPixel()
  }
}

export function sendMetaEvent(name, data, allowed, eventId, grant) {
  try {
    const id = configuredPixel()
    if (!id || !events.has(name) || !allowed()) return false
    if (grant !== undefined && !validExternalGrant(grant)) return false
    if (session && session.grant !== grant) stopMetaPixel()
    if (!session) {
      const frame = document.createElement('iframe')
      frame.hidden = true
      frame.title = 'Advertising measurement'
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.referrerPolicy = 'no-referrer'
      frame.src = '/meta-measurement.html'
      const state = { frame, grant, allowed, queue: [], ready: false, initialized: grant === undefined }
      session = state
      frame.addEventListener('load', () => {
        state.ready = true
        flush(state)
      }, { once: true })
      document.body.appendChild(frame)
      if (grant !== undefined) {
        const remaining = Number(grant.split(':')[1]) + 30 * 86400000 - Date.now()
        const expire = () => {
          if (session !== state) return
          if (!state.allowed()) stopMetaPixel()
          else {
            state.expiry = setTimeout(expire, Math.min(86400000, Number(grant.split(':')[1]) + 30 * 86400000 - Date.now()))
            state.expiry.unref?.()
          }
        }
        state.expiry = setTimeout(expire, Math.min(86400000, remaining))
        state.expiry.unref?.()
        void deriveMetaExternalId(grant).then(externalId => {
          if (session !== state) return
          if (!externalId || !state.allowed()) return stopMetaPixel()
          state.externalId = externalId
          state.initialized = true
          flush(state)
        }).catch(() => { if (session === state) stopMetaPixel() })
      }
    }
    if (session.queue.length >= 50) return false
    session.queue.push({ id, name, data, ...(eventId && { eventId }) })
    flush(session)
    return true
  } catch {
    stopMetaPixel()
    return false
  }
}

function amount(value) {
  if (typeof value === 'number') return value
  return typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN
}

export function metaCommerce(items, total) {
  if (!Array.isArray(items) || !items.length) return null
  const contents = items.map(item => ({
    id: item?.meta_id ?? item?.item_id,
    item_price: amount(item?.price),
    quantity: amount(item?.quantity),
  }))
  if (contents.some(({ id, item_price, quantity }) =>
    !/^(?:sw-v-[1-9]\d{0,19}|combo-[a-z0-9][a-z0-9._-]{0,99}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(id ?? '') ||
    !Number.isFinite(item_price) || item_price < 0 ||
    !Number.isSafeInteger(quantity) || quantity <= 0)) return null
  const value = total === undefined ? contents.reduce((sum, line) => sum + line.item_price * line.quantity, 0) : amount(total)
  const numItems = contents.reduce((sum, line) => sum + line.quantity, 0)
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(numItems)) return null
  return {
    currency: 'LKR', value, content_type: 'product', contents,
    content_ids: contents.map(line => line.id),
    num_items: numItems,
  }
}
