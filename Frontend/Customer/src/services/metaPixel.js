const origin = 'https://southwest.lk'
const events = new Set(['PageView', 'ViewContent', 'Search', 'AddToCart', 'AddToWishlist',
  'InitiateCheckout', 'AddPaymentInfo', 'CompleteRegistration', 'Purchase'])
let frame
let queue = []
let ready = false

export function configuredPixel(env = import.meta.env, location = globalThis.location) {
  return env?.PROD && env.MODE === 'production' && env.VITE_META_PIXEL_ENABLED === 'true' &&
    location?.origin === origin && /^\d{5,30}$/.test(env.VITE_META_PIXEL_ID ?? '')
    ? env.VITE_META_PIXEL_ID : null
}

export function stopMetaPixel() {
  frame?.remove()
  frame = undefined
  queue = []
  ready = false
}

export function sendMetaEvent(name, data, allowed, eventId) {
  try {
    const id = configuredPixel()
    if (!id || !events.has(name) || !allowed()) return false
    if (!frame) {
      const target = document.createElement('iframe')
      target.hidden = true
      target.title = 'Advertising measurement'
      target.setAttribute('sandbox', 'allow-scripts')
      target.referrerPolicy = 'no-referrer'
      target.src = '/meta-measurement.html'
      target.addEventListener('load', () => {
        if (frame !== target || !allowed()) return
        ready = true
        for (const message of queue.splice(0)) target.contentWindow.postMessage(message, '*')
      }, { once: true })
      document.body.appendChild(target)
      frame = target
    }
    const message = { id, name, data, ...(eventId && { eventId }) }
    // The sandbox has an opaque origin. Only validated public data crosses it.
    if (ready) frame.contentWindow.postMessage(message, '*')
    else if (queue.length < 50) queue.push(message)
    else return false
    return true
  } catch {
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
