import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const analyticsUrl = new URL('../src/services/analytics.js', import.meta.url)
const structuredUrl = new URL('../src/utils/structuredData.js', import.meta.url)

function mockFetch(t, implementation) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch')
  Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: implementation })
  t.after(() => Object.defineProperty(globalThis, 'fetch', descriptor))
}

async function loadAnalyticsModule(pixelEnv, apiUrl) {
  const directory = await mkdtemp(join(tmpdir(), 'southwest-analytics-'))
  const source = await readFile(analyticsUrl, 'utf8')
  const pixelUrl = new URL('../src/services/metaPixel.js', import.meta.url)
  if (pixelEnv) {
    const pixel = await readFile(pixelUrl, 'utf8')
    const mockPath = join(directory, 'metaPixel.mjs')
    await writeFile(mockPath, pixel.replaceAll('env = import.meta.env', `env = ${JSON.stringify(pixelEnv)}`))
    pixelUrl.href = pathToFileURL(mockPath).href
  }
  const testSource = source.replace('import.meta.env.VITE_API_URL', JSON.stringify(apiUrl ?? '')).replace('./metaPixel.js', pixelUrl.href).replace('../utils/shopPagination.js', new URL('../src/utils/shopPagination.js', import.meta.url).href).replace('import.meta.env?.VITE_GA_MEASUREMENT_ID', "'G-TEST123'")
  const modulePath = join(directory, 'analytics.mjs')
  await writeFile(modulePath, testSource)
  try {
    return await import(`${pathToFileURL(modulePath).href}?test=${Date.now()}`)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function installBrowserStorage() {
  const values = new Map()
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage })
  return { storage, values }
}

function installAnalyticsBrowser() {
  const scripts = []
  globalThis.window = { dataLayer: [], location: new URL('https://store.example/') }
  globalThis.document = {
    title: 'Product details | South West',
    querySelector: selector => scripts.find(script => selector.includes(script.src)) || null,
    createElement: () => ({}),
    head: { appendChild: script => scripts.push(script) },
  }
  return scripts
}

test('analytics requires explicit consent, revokes tracking, and injects GA only once', async () => {
  installBrowserStorage()
  const scripts = installAnalyticsBrowser()
  const analytics = await loadAnalyticsModule()

  analytics.trackEvent('before_consent')
  assert.equal(scripts.length, 0)
  analytics.setAnalyticsConsent(true)
  analytics.trackEvent('after_accept')
  assert.equal(scripts.length, 1)

  analytics.setAnalyticsConsent(false)
  analytics.trackEvent('after_reject')
  const events = window.dataLayer.map(call => Array.from(call))
  assert.equal(events.filter(call => call[0] === 'event').length, 1)
  assert.ok(events.some(call => call[0] === 'consent' && call[1] === 'update' && call[2].analytics_storage === 'denied'))

  analytics.setAnalyticsConsent(true)
  analytics.trackEvent('after_reaccept')
  assert.equal(scripts.length, 1)
  assert.equal(window.dataLayer.map(call => Array.from(call)).filter(call => call[0] === 'event').length, 2)
})

test('analytics fails closed when browser storage is unavailable', async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked') } })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { throw new Error('blocked') } })
  const scripts = installAnalyticsBrowser()
  const analytics = await loadAnalyticsModule()

  assert.doesNotThrow(() => analytics.rememberCampaignParams('?utm_source=launch'))
  analytics.trackEvent('blocked')
  assert.equal(scripts.length, 0)
  assert.equal(window.dataLayer.length, 0)
})

test('analytics uses public product IDs and only keeps safe campaign attribution in page URLs', async () => {
  installBrowserStorage()
  installAnalyticsBrowser()
  const analytics = await loadAnalyticsModule()
  analytics.setAnalyticsConsent(true)

  const item = analytics.analyticsItem({ id: 123, public_id: 'public-uuid', item_name: 'Lamp' })
  assert.equal(item.item_id, 'public-uuid')

  analytics.trackPageView({
    path: '/product/lamp-123e4567-e89b-12d3-a456-426614174000',
    query: { utm_source: 'newsletter', email: 'person@example.com', token: 'secret', utm_campaign: 'person@example.com' },
    meta: {},
  })
  analytics.trackPageView({ path: '/person@example.com', query: {}, meta: {} })
  const pageView = window.dataLayer.map(call => Array.from(call)).find(call => call[0] === 'event' && call[1] === 'page_view')
  assert.match(pageView[2].page_location, /utm_source=newsletter/)
  assert.doesNotMatch(pageView[2].page_location, /email|token|person@example/)
  assert.equal(window.dataLayer.map(call => Array.from(call)).filter(call => call[0] === 'event' && call[1] === 'page_view').length, 1)
})

test('purchase tracking requires consent, deduplicates across reloads, and excludes order identifiers', async () => {
  const { values } = installBrowserStorage()
  installAnalyticsBrowser()
  const analytics = await loadAnalyticsModule()
  const purchase = {
    transaction_id: 'order-123',
    order_id: 123,
    customer_id: 42,
    currency: 'LKR',
    value: 2400,
    items: [{ item_id: 'public-product-id', item_name: 'Product', quantity: 1, price: 2400 }],
  }

  assert.equal(analytics.trackPurchaseOnce('order-123', purchase), false)
  assert.equal(values.size, 0)
  analytics.setAnalyticsConsent(true)
  assert.equal(analytics.trackPurchaseOnce('order-123', purchase), true)
  assert.equal(analytics.trackPurchaseOnce('order-123', purchase), false)

  const purchaseEvent = window.dataLayer.map(call => Array.from(call)).find(call => call[0] === 'event' && call[1] === 'purchase')
  assert.equal(purchaseEvent[2].transaction_id, undefined)
  assert.equal(purchaseEvent[2].order_id, undefined)
  assert.equal(purchaseEvent[2].customer_id, undefined)
  assert.ok([...values.keys()].some(key => key.startsWith('southwestGa4Purchase:')))
})

test('checkout milestone events require consent and are deduplicated for refreshed checkout data', async () => {
  const { values } = installBrowserStorage()
  installAnalyticsBrowser()
  const analytics = await loadAnalyticsModule()
  const payload = { currency: 'LKR', value: 2400, items: [{ item_id: 'public-id', quantity: 1 }] }

  assert.equal(analytics.trackEventOncePerSession('begin_checkout', 'cart-fingerprint', payload), false)
  assert.equal(values.size, 0)
  analytics.setAnalyticsConsent(true)
  assert.equal(analytics.trackEventOncePerSession('begin_checkout', 'cart-fingerprint', payload), true)
  assert.equal(analytics.trackEventOncePerSession('begin_checkout', 'cart-fingerprint', payload), false)
  assert.equal(window.dataLayer.map(call => Array.from(call)).filter(call => call[0] === 'event' && call[1] === 'begin_checkout').length, 1)
})

test('Product schema validates required fields and omits unknown stock availability', async () => {
  const { productSchema, itemListSchema } = await import(structuredUrl.href)
  const image = 'https://cdn.southwest.lk/products/lamp.webp'
  const path = '/product/lamp-123e4567-e89b-12d3-a456-426614174000'
  assert.equal(productSchema({ item_name: 'Lamp', price: 0 }, path, image), null)
  assert.equal(productSchema({ item_name: 'Lamp', price: 10 }, '/product/undefined', image), null)
  assert.equal(productSchema({ item_name: 'Lamp', price: 10 }, path, 'javascript:alert(1)'), null)

  const schema = productSchema({ item_name: 'Lamp', price: 10 }, path, image)
  assert.equal(schema.offers.url, `https://southwest.lk${path}`)
  assert.equal(Object.hasOwn(schema.offers, 'availability'), false)
  assert.equal(schema.image, image)

  const list = itemListSchema([
    { name: 'Lamp', path },
    { name: 'Invalid', path: '/product/undefined' },
  ])
  assert.equal(list.itemListElement.length, 1)
})

test('consented numbered Shop page view retains all supported attribution fields', async () => {
  installBrowserStorage()
  installAnalyticsBrowser()
  const analytics = await loadAnalyticsModule()
  analytics.setAnalyticsConsent(true)
  const query = {utm_source:'search', utm_medium:'cpc', utm_campaign:'sale', gclid:'A-123456789', fbclid:'Fb_123456789'}
  analytics.trackPageView({path:'/shop/page/2', query:{...query, brand:'9'}})
  const event = window.dataLayer.map(call => Array.from(call)).find(call => call[1] === 'page_view')
  const url = new URL(event[2].page_location)
  assert.equal(url.pathname, '/shop/page/2')
  assert.deepEqual(Object.fromEntries(url.searchParams), query)
})

const productionPixelEnv = {
  PROD: true, MODE: 'production', VITE_META_PIXEL_ENABLED: 'true', VITE_META_PIXEL_ID: '12345678',
}

function installPixelBrowser() {
  const scripts = installAnalyticsBrowser()
  const frames = []
  const messages = []
  globalThis.location = new URL('https://southwest.lk/')
  window.location = globalThis.location
  document.body = { appendChild(frame) { frames.push(frame) } }
  document.createElement = tag => tag === 'iframe' ? {
    setAttribute(key, value) { this[key] = value },
    addEventListener(_name, callback) { this.load = callback },
    contentWindow: { postMessage(message) { messages.push(message) } },
    remove() { frames.splice(frames.indexOf(this), 1) },
  } : {}
  return { frames, scripts, messages }
}

test('Meta requires an approved production build and exact HTTPS origin', async () => {
  const { configuredPixel } = await import('../src/services/metaPixel.js')
  const location = new URL('https://southwest.lk/')
  assert.equal(configuredPixel({}, location), null)
  for (const override of [
    { VITE_META_PIXEL_ID: '' }, { VITE_META_PIXEL_ENABLED: 'false' },
    { PROD: false, MODE: 'development' }, { MODE: 'staging' }, { MODE: 'preview' },
  ]) assert.equal(configuredPixel({ ...productionPixelEnv, ...override }, location), null)
  for (const url of ['https://staging.southwest.lk/', 'https://www.southwest.lk/', 'http://southwest.lk/', 'http://localhost:5173/']) {
    assert.equal(configuredPixel(productionPixelEnv, new URL(url)), null)
  }
  assert.equal(configuredPixel(productionPixelEnv, location), productionPixelEnv.VITE_META_PIXEL_ID)
})

test('independent consent and sandboxed page delivery with revocation', async () => {
  installBrowserStorage()
  const { frames, scripts, messages } = installPixelBrowser()
  const analytics = await loadAnalyticsModule(productionPixelEnv)
  const home = { path: '/', query: { search: 'person@example.com' } }
  analytics.trackPageView(home)
  assert.equal(frames.length, 0)
  assert.equal(scripts.length, 0)
  analytics.setCookiePreferences(true, false)
  assert.equal(scripts.length, 1)
  assert.equal(frames.length, 0)
  analytics.setCookiePreferences(false, true)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].sandbox, 'allow-scripts')
  assert.equal(frames[0].referrerPolicy, 'no-referrer')
  assert.equal(frames[0].src, '/meta-measurement.html')
  frames[0].load()
  analytics.trackPageView(home)
  analytics.trackPageView({ path: '/brand/example/page/2' })
  analytics.trackPageView({ path: '/guest-orders/123' })
  analytics.trackPageView({ path: '/checkout/private-token', meta: { noAnalytics: true } })
  assert.deepEqual(messages.map(message => message.data.page_path), ['/', '/brand/:collection'])
  analytics.setCookiePreferences(false, false)
  assert.equal(frames.length, 0)
  assert.equal(analytics.trackRegistration(), false)
  analytics.setCookiePreferences(true, true)
  assert.equal(analytics.trackRegistration(), true)
  assert.equal(scripts.length, 1)
})

test('pending Pixel frames discard queued events when consent is revoked', async () => {
  installBrowserStorage()
  const { frames, messages } = installPixelBrowser()
  const analytics = await loadAnalyticsModule(productionPixelEnv)
  analytics.setCookiePreferences(false, true)
  assert.equal(analytics.trackSearch('desk lamp'), true)
  assert.equal(analytics.trackSearch('person@example.com'), false)
  assert.equal(analytics.trackSearch('password: abc'), false)
  const oldFrame = frames[0]
  analytics.setCookiePreferences(false, false)
  oldFrame.load()
  assert.deepEqual(messages, [])
})

test('private invitation documents never load either provider', async () => {
  installBrowserStorage()
  const { frames, scripts } = installPixelBrowser()
  window.location = new URL('https://southwest.lk/product/lamp#review-token=private')
  const analytics = await loadAnalyticsModule(productionPixelEnv)
  analytics.setCookiePreferences(true, true)
  assert.equal(analytics.trackRegistration(), false)
  assert.equal(analytics.trackEvent('test'), false)
  assert.equal(frames.length, 0)
  assert.equal(scripts.length, 0)
})

test('validated mixed-cart events and independent Google and Meta purchase markers', async () => {
  installBrowserStorage()
  const { frames, messages } = installPixelBrowser()
  const analytics = await loadAnalyticsModule(productionPixelEnv)
  analytics.setCookiePreferences(true, true)
  const items = [
    analytics.metaProductItem({ email: 'person@example.com' }, 2, 100, { id: '18' }),
    analytics.metaComboItem({ reference: 'WINDOW-KIT', customerName: 'Private' }, 1, 450),
  ]
  assert.equal(analytics.trackMetaOnce('InitiateCheckout', 'cart', items), true)
  assert.equal(analytics.trackMetaOnce('InitiateCheckout', 'cart', items), false)
  assert.equal(analytics.trackMetaOnce('AddPaymentInfo', 'cart', items, 700), true)
  assert.equal(analytics.trackPurchaseOnce('9876', { items, value: 700 }), true)
  assert.equal(analytics.trackMetaOnce('Purchase', '9876', items, 700, true), true)
  assert.equal(analytics.trackMetaOnce('Purchase', '9876', items, 700, true), false)
  frames[0].load()
  assert.deepEqual(messages.map(message => message.name), ['InitiateCheckout', 'AddPaymentInfo', 'Purchase'])
  assert.deepEqual(messages[2].data, {
    currency: 'LKR', value: 700, content_type: 'product',
    content_ids: ['sw-v-18', 'combo-WINDOW-KIT'], num_items: 3,
    contents: [{ id: 'sw-v-18', quantity: 2, item_price: 100 }, { id: 'combo-WINDOW-KIT', quantity: 1, item_price: 450 }],
  })
  assert.doesNotMatch(JSON.stringify(messages), /9876|person@example|Private/)
  assert.equal(analytics.trackMetaCommerce('AddToCart', [{ ...items[0], price: Infinity }]), false)
  assert.equal(analytics.trackMetaCommerce('AddToCart', [{ ...items[0], quantity: -1 }]), false)
})

test('card purchase requires current checkout intent and a confirmed paid receipt', async () => {
  installBrowserStorage()
  const { frames, messages } = installPixelBrowser()
  const analytics = await loadAnalyticsModule(productionPixelEnv)
  analytics.setCookiePreferences(false, true)
  const status = {
    orderId: '123', gatewayStatus: 'confirmed', paymentStatus: 'paid', orderPaymentStatus: 'paid',
    receipt: { amount: '90.00', currency: 'LKR', orderReference: 'private-reference' },
  }
  assert.equal(analytics.trackVerifiedCardPurchase(status), false)
  analytics.rememberCardPurchase('123', [{ meta_id: 'sw-v-18', price: 80, quantity: 1 }], analytics.advertisingConsent())
  for (const paymentStatus of ['pending', 'failed', 'cancelled', 'refunded', 'partially_refunded']) {
    assert.equal(analytics.trackVerifiedCardPurchase({ ...status, paymentStatus }), false)
  }
  const queued = await Promise.all([
    Promise.resolve().then(() => analytics.trackVerifiedCardPurchase(status)),
    Promise.resolve().then(() => analytics.trackVerifiedCardPurchase(status)),
  ])
  assert.deepEqual(queued, [true, false])
  frames[0].load()
  assert.equal(messages.length, 1)
  assert.equal(messages[0].data.value, 90)
  assert.doesNotMatch(JSON.stringify(messages), /private-reference/)
})

test('Meta sandbox initializes once and accepts only messages from the production parent', async () => {
  const { runInNewContext } = await import('node:vm')
  const frameScript = await readFile(new URL('../public/meta-measurement.js', import.meta.url), 'utf8')
  let messageHandler
  const scripts = []
  const parent = {}
  const window = {
    parent,
    addEventListener(_name, handler) { messageHandler = handler },
  }
  runInNewContext(frameScript, {
    window,
    document: { createElement: () => ({}), head: { appendChild: script => scripts.push(script) } },
  })
  const data = { id: '12345678', name: 'PageView', data: { page_path: '/' } }
  messageHandler({ origin: 'https://staging.southwest.lk', source: parent, data })
  messageHandler({ origin: 'https://southwest.lk', source: {}, data })
  assert.equal(scripts.length, 0)

  messageHandler({ origin: 'https://southwest.lk', source: parent, data })
  messageHandler({ origin: 'https://southwest.lk', source: parent, data: { ...data, name: 'Purchase' } })
  assert.equal(scripts.length, 1)
  assert.equal(scripts[0].async, true)
  assert.equal(scripts[0].src, 'https://connect.facebook.net/en_US/fbevents.js')
  // With the SDK blocked, commands stay in its stub without throwing.
  assert.equal(JSON.stringify(window.fbq.queue.map(call => Array.from(call).slice(0, 3))),
    JSON.stringify([
      ['set', 'autoConfig', false], ['init', '12345678'],
      ['trackSingle', '12345678', 'PageView'], ['trackSingle', '12345678', 'Purchase'],
    ]))
})

test('Meta PageView follows navigation and never includes dynamic URL segments', async () => {
  installBrowserStorage()
  const { frames, messages } = installPixelBrowser()
  const analytics = await loadAnalyticsModule(productionPixelEnv)
  analytics.setCookiePreferences(false, true)
  const product = { path: '/product/pasted-token-123e4567-e89b-12d3-a456-426614174000' }
  analytics.trackPageView(product)
  frames[0].load()
  analytics.trackPageView({ ...product, query: { variant: '18' } })
  analytics.setCookiePreferences(false, false)
  analytics.setCookiePreferences(false, true)
  assert.equal(frames.length, 0)
  analytics.trackPageView({ path: '/payment-result', query: { orderId: '123' } })
  analytics.trackPageView(product)
  frames[0].load()
  assert.deepEqual(messages.map(message => message.data.page_path), ['/product/:product', '/product/:product'])
  assert.doesNotMatch(JSON.stringify(messages), /pasted-token|123e4567|orderId/)
})

test('purchase values come from order totals while catalogue lines retain their own quantities', async () => {
  const { metaCommerce } = await import('../src/services/metaPixel.js')
  const product = { meta_id: 'sw-v-18', quantity: 2, price: '10.90' }
  const combo = { item_id: 'combo-DESK-KIT', quantity: 3, price: '52.80' }
  for (const [lines, authoritativeTotal, quantities] of [
    [[product], '30.80', [2]],
    [[combo], '172.40', [3]],
    [[product, combo], '184.20', [2, 3]],
  ]) {
    const event = metaCommerce(lines, authoritativeTotal)
    assert.equal(event.value, Number(authoritativeTotal))
    assert.equal(event.currency, 'LKR')
    assert.deepEqual(event.contents.map(line => line.quantity), quantities)
    assert.equal(event.num_items, quantities.reduce((sum, n) => sum + n, 0))
    assert.equal(event.contents.length, lines.length)
  }
})

test('Google campaign storage begins only with analytics consent and clears on revocation', async () => {
  const { storage } = installBrowserStorage()
  installAnalyticsBrowser()
  const analytics = await loadAnalyticsModule()
  analytics.rememberCampaignParams('?utm_source=launch')
  assert.equal(storage.getItem('southwestCampaign'), null)
  analytics.trackPageView({ path: '/', query: { utm_source: 'launch' } })
  analytics.setCookiePreferences(true, false)
  assert.deepEqual(JSON.parse(storage.getItem('southwestCampaign')), { utm_source: 'launch' })
  analytics.setCookiePreferences(false, false)
  assert.equal(storage.getItem('southwestCampaign'), null)
})

test('browser COD and card Purchase preserve the backend event ID', async () => {
  installBrowserStorage()
  const { frames, messages } = installPixelBrowser()
  const analytics = await loadAnalyticsModule(productionPixelEnv)
  analytics.setCookiePreferences(false, true)
  const items = [{ meta_id: 'sw-v-18', price: 80, quantity: 1 }]
  const codId = '123e4567-e89b-42d3-a456-426614174000'
  const cardId = '123e4567-e89b-42d3-a456-426614174001'
  assert.equal(analytics.trackMetaOnce('Purchase', 'cod-order', items, 80, true, codId), true)
  analytics.rememberCardPurchase('card-order', items, analytics.advertisingConsent(), cardId)
  assert.equal(analytics.trackVerifiedCardPurchase({
    orderId: 'card-order', gatewayStatus: 'confirmed', paymentStatus: 'paid', orderPaymentStatus: 'paid',
    receipt: { currency: 'LKR', amount: '80.00' },
  }), true)
  frames[0].load()
  assert.deepEqual(messages.map(message => [message.name, message.eventId]), [['Purchase', codId], ['Purchase', cardId]])
})

test('temporary grant failure retries and cross-tab withdrawal clears authorization', async t => {
  const { storage } = installBrowserStorage()
  installPixelBrowser()
  const listeners = new Map()
  window.addEventListener = (name, handler) => listeners.set(name, handler)
  let accepted = 0
  let revoked = 0
  let resolveRevoke
  const revokedRequest = new Promise(resolve => { resolveRevoke = resolve })
  mockFetch(t, async (_url, options) => {
    const request = JSON.parse(options.body)
    if (!request.accepted) {
      revoked++
      resolveRevoke()
      return new Response(null, { status: 204 })
    }
    accepted++
    return accepted === 1 ? new Response(null, { status: 503 })
      : Response.json({ expiresAt: new Date(Date.now() + 23 * 60 * 60 * 1000).toISOString() })
  })
  const analytics = await loadAnalyticsModule(productionPixelEnv, 'https://api.southwest.lk/api')
  analytics.setCookiePreferences(false, true)
  const choice = analytics.advertisingConsent()
  assert.deepEqual(analytics.purchaseAdvertisingHeaders(choice), {})
  for (let i = 0; i < 40 && !Object.keys(analytics.purchaseAdvertisingHeaders(choice)).length; i++) {
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.equal(accepted, 2)
  assert.equal(analytics.purchaseAdvertisingHeaders(choice)['X-Meta-Advertising-Grant'], choice.slice(9))
  storage.setItem('southwestAdvertisingConsent', 'rejected')
  listeners.get('storage')({ key: 'southwestAdvertisingConsent', oldValue: choice })
  assert.deepEqual(analytics.purchaseAdvertisingHeaders(choice), {})
  await revokedRequest
  assert.equal(revoked, 1)
})

test('restricted consent rejects legacy preferences and registers a fresh v8 grant', async t => {
  const { storage } = installBrowserStorage()
  installPixelBrowser()
  storage.setItem('southwestAdvertisingConsent', 'accepted:' + crypto.randomUUID() + ':' + Date.now())
  let grant
  mockFetch(t, async (_url, { body }) => {
    const value = JSON.parse(body)
    if (!value.accepted) return new Response(null, { status: 204 })
    grant = value.grant
    return Response.json({ expiresAt: new Date(Date.now() + 60000).toISOString() })
  })
  const analytics = await loadAnalyticsModule({ ...productionPixelEnv, VITE_META_CAPI_EXTERNAL_ID_ENABLED: 'true' }, 'https://api.southwest.lk/api')
  assert.equal(analytics.metaAllowed(), false)
  assert.equal(analytics.advertisingChoiceNeedsUpdate(), true)
  analytics.setCookiePreferences(false, true)
  for (let i = 0; i < 10 && !analytics.metaAllowed(); i++) await new Promise(resolve => setImmediate(resolve))
  assert.match(grant, /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}:\d{13}$/)
  assert.equal(analytics.metaAllowed(), true)
  assert.equal(analytics.purchaseAdvertisingHeaders(analytics.advertisingConsent())['X-Meta-Advertising-Grant'], grant)
  analytics.setCookiePreferences(false, false)
  assert.equal(analytics.metaAllowed(), false)
})

test('Pixel waits for the identical backend hash and drops hash work after consent invalidation', async t => {
  const { createHash } = await import('node:crypto')
  const externalId = grant => createHash('sha256').update('southwest-meta-external-id-v1:' + grant).digest('hex')
  const { frames, messages } = installPixelBrowser()
  const pixel = await readFile(new URL('../src/services/metaPixel.js', import.meta.url), 'utf8')
  const source = pixel.replaceAll('env = import.meta.env', 'env = ' + JSON.stringify(productionPixelEnv))
  const { sendMetaEvent, stopMetaPixel } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  const grant = '12345678-1234-8234-9234-123456789abc:' + Date.now()
  const digest = crypto.subtle.digest.bind(crypto.subtle)
  let finish
  t.mock.method(crypto.subtle, 'digest', (...args) => new Promise(resolve => { finish = () => resolve(digest(...args)) }))
  let allowed = true
  sendMetaEvent('Purchase', {}, () => allowed, 'fixture', grant)
  frames[0].load()
  assert.equal(messages.length, 0)
  allowed = false
  await finish()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(messages.length, 0)
  assert.equal(frames.length, 0)
  allowed = true
  sendMetaEvent('PageView', {}, () => allowed, undefined, grant)
  sendMetaEvent('Purchase', {}, () => allowed, 'same-event', grant)
  frames[0].load()
  await finish()
  for (let i = 0; i < 10 && messages.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(messages.map(message => message.name), ['PageView', 'Purchase'])
  assert.equal(messages[1].externalId, externalId(grant))
  assert.equal(messages[1].eventId, 'same-event')
  assert.ok(!JSON.stringify(messages).includes(grant))
  stopMetaPixel()
})

test('measurement iframe initializes with a validated digest and rejects identifier changes', async () => {
  const { runInNewContext } = await import('node:vm')
  const script = await readFile(new URL('../public/meta-measurement.js', import.meta.url), 'utf8')
  const parent = {}
  const scripts = []
  let receive
  const window = { parent, addEventListener(_name, handler) { receive = handler } }
  runInNewContext(script, {
    window, document: { createElement: () => ({}), head: { appendChild: node => scripts.push(node) } },
  })
  const emit = externalId => receive({ origin: 'https://southwest.lk', source: parent,
    data: { id: '12345678', name: 'Purchase', eventId: '12345678-1234-4234-9234-123456789abc', externalId } })
  emit('raw-grant')
  assert.equal(scripts.length, 0)
  const digest = 'a'.repeat(64)
  emit(digest)
  emit('b'.repeat(64))
  assert.equal(scripts.length, 1)
  assert.equal(window.fbq.queue.length, 3)
  assert.equal(window.fbq.queue[1][2].external_id, digest)
  assert.equal(window.fbq.queue[2][4].eventID, '12345678-1234-4234-9234-123456789abc')
})
