import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const customer = 'https://staging.southwest.lk'
const api = 'https://api-staging.southwest.lk'
const token = 'a'.repeat(64)
const dist = new URL('../dist-staging/', import.meta.url)
const options = { skip: !process.env.CHROME_BIN || process.env.SW_STAGING_SDK !== 'true', timeout: 30000 }

test('compiled staging checkout follows backend capability and ignores forged return status', options, async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
  t.after(() => browser.close())
  const page = await browser.newPage({ serviceWorkers: 'block' })
  let card = false
  const sessionRequests = []
  const items = [{ item_id: 1, item_name: 'Fixture', variant_id: 1, variant_name: 'Test SKU', quantity: 1, unit_price: 250 }]
  await page.addInitScript(token => {
    sessionStorage.setItem('guestCheckoutToken',token)
    sessionStorage.setItem('southWestGuestCheckoutAddress:' + token, JSON.stringify({
      recipient_name:'Test Buyer', customer_email:'buyer@example.invalid', phone:'0000000000',
      address_line_1:'Fixture', city:'Fixture', area_id:1, district_id:1
    }))
  }, token)
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === customer) {
      if (req.resourceType() === 'document') return route.fulfill({ path: fileURLToPath(new URL('index.html', dist)) })
      if (url.pathname.startsWith('/assets/')) return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), dist)) })
    }
    if (url.origin !== api) return route.fulfill({ status: 204 })
    const headers = { 'access-control-allow-origin': customer, 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (url.pathname.endsWith('/gateway/availability')) return route.fulfill({ headers, json: { card } })
    if (url.pathname.startsWith('/api/gateway/') && req.method() === 'POST') sessionRequests.push(url.pathname)
    let data = []
    if (url.pathname.endsWith('/guest-checkout/session')) data = { items }
    if (url.pathname.endsWith('/guest-checkout/quote')) data = { items, subtotal:250, total_amount:250, shipping_amount:0 }
    return route.fulfill({ headers, json:{ data } })
  })
  for (card of [false, true]) {
    await page.goto(customer + '/checkout/' + token)
    await page.locator('.summary-item').first().waitFor()
    assert.equal(await page.locator('input[value="cod"]').count(), 1)
    const choice = page.locator('input[value="card"]')
    if (card) await choice.waitFor({ state: 'attached' })
    assert.equal(await choice.count(), Number(card))
  }
  await page.goto(customer + '/payment-result?statusCode=1&status=SUCCESS')
  await page.getByText(/session could not be recovered/).waitFor()
  assert.equal(await page.getByText('Your payment has been verified.').count(), 0)
  assert.deepEqual(sessionRequests, [])
})
