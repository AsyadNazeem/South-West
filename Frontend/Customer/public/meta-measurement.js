// Runs in an opaque sandbox. The Pixel cannot read the storefront's URL or DOM.
{
  const eventNames = new Set(['PageView', 'ViewContent', 'Search', 'AddToCart', 'AddToWishlist',
    'InitiateCheckout', 'AddPaymentInfo', 'CompleteRegistration', 'Purchase'])
  let pixelId
  let matchingId
  window.addEventListener('message', event => {
    if (event.origin !== 'https://southwest.lk' || event.source !== window.parent || window.parent === window) return
    const { id, name, data, eventId, externalId } = event.data ?? {}
    if (!/^\d{5,30}$/.test(id ?? '') || !eventNames.has(name) ||
        (externalId !== undefined && (typeof externalId !== 'string' || !/^[a-f0-9]{64}$/.test(externalId)))) return
    if (!pixelId) {
      pixelId = id
      matchingId = externalId
      const fbq = window.fbq = window._fbq = function () {
        if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments)
        else fbq.queue.push(arguments)
      }
      fbq.push = fbq
      fbq.loaded = true
      fbq.version = '2.0'
      fbq.queue = []
      fbq('set', 'autoConfig', false, id)
      if (matchingId) fbq('init', id, { external_id: matchingId })
      else fbq('init', id)

      const script = document.createElement('script')
      script.async = true
      script.src = 'https://connect.facebook.net/en_US/fbevents.js'
      document.head.appendChild(script)
    }
    if (id !== pixelId || matchingId !== externalId) return
    if (typeof eventId === 'string' && /^[a-f0-9-]{36}$/i.test(eventId)) {
      window.fbq('trackSingle', pixelId, name, data, { eventID: eventId })
    } else {
      window.fbq('trackSingle', pixelId, name, data)
    }
  })
}
