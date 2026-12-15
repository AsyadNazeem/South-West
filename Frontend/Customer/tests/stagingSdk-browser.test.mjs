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
  let rejectCardQuote = false
  let settled = false
  const quotes = []
  const sessionRequests = []
  const shippingAddress = { id: 7, address_type: 'shipping', is_default: true, recipient_name: 'Fixture Buyer', city: 'Colombo' }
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
    if (url.pathname === '/api/gateway/recovery/orders/10/status') {
      if (req.headers()['x-gateway-recovery-token'] !== token) {
        return route.fulfill({ status: 404, headers, json: { code: 'ORDER_UNAVAILABLE' } })
      }
      return route.fulfill({ headers, json: {
        orderId: '10', orderStatus: 'pending',
        paymentStatus: settled ? 'paid' : 'pending',
        orderPaymentStatus: settled ? 'paid' : 'unpaid',
        gatewayStatus: settled ? 'confirmed' : 'pending_verification',
        ...(settled ? { receipt: { orderReference: 'SW-10', amount: '290.00', currency: 'LKR', canViewOrder: false } }
          : { checkoutActivity: 'inactive' })
      } })
    }
    if (url.pathname === '/api/gateway/guest/orders/11/status') {
      if (req.headers()['x-guest-checkout-token'] !== token) {
        return route.fulfill({ status: 404, headers, json: { code: 'ORDER_UNAVAILABLE' } })
      }
      return route.fulfill({ headers, json: {
        orderId: '11', orderStatus: 'pending', paymentStatus: 'pending',
        orderPaymentStatus: 'unpaid', gatewayStatus: 'not_started',
        continuation: { action: 'dispatch_first', reason: 'FIRST_DISPATCH_AVAILABLE' }
      } })
    }
    if (url.pathname.startsWith('/api/gateway/') && req.method() === 'POST') sessionRequests.push(url.pathname)
    let data = []
    if (url.pathname.endsWith('/guest-checkout/session')) data = { items }
    if (url.pathname.endsWith('/customer/addresses')) data = [shippingAddress, { ...shippingAddress, id: 8, is_default: false }]
    if (url.pathname.endsWith('/customer-cart/')) data = { id: 2, items }
    if (url.pathname.endsWith('-checkout/quote')) {
      const payload = req.postDataJSON()
      quotes.push(payload)
      if (rejectCardQuote && payload.payment_method === 'card') {
        return route.fulfill({ status: 400, headers, json: { message: 'Invalid payment method.' } })
      }
      const shipping = payload.payment_method === 'card' ? 40 : 75
      data = { items, subtotal: 250, total_amount: 250 + shipping, shipping_amount: shipping,
        address_id: payload.address_id }
    }
    return route.fulfill({ headers, json:{ data } })
  })
  for (card of [false, true]) {
    await page.goto(customer + '/checkout/' + token)
    await page.locator('.summary-item').first().waitFor()
    assert.equal(await page.locator('input[value="cod"]').count(), 1)
    const choice = page.locator('input[value="card"]')
    if (card) await choice.waitFor({ state: 'attached' })
    assert.equal(await choice.count(), Number(card))
    await page.locator('.total-row').getByText(/325/).waitFor()
    if (card) {
      await page.locator('label').filter({ has: choice }).click()
      await page.locator('.total-row').getByText(/290/).waitFor()
      assert.equal(quotes.at(-1).district_id, 1)
      assert.equal(quotes.at(-1).payment_method, 'card')
    }
  }
  await page.addInitScript(() => sessionStorage.setItem('customerToken', 'fixture-customer'))
  await page.goto(customer + '/checkout')
  await page.locator('.total-row').getByText(/325/).waitFor()
  const cardChoice = page.locator('label').filter({ has: page.locator('input[value="card"]') })
  await cardChoice.click()
  await page.locator('.total-row').getByText(/290/).waitFor()
  assert.equal(quotes.at(-1).address_id, 7)
  assert.equal(await page.getByRole('button', { name: 'Proceed to payment' }).isEnabled(), true)

  rejectCardQuote = true
  await page.locator('label').filter({ has: page.locator('input[name="shipping-address"][value="8"]') }).click()
  await page.getByText('Invalid payment method.').waitFor()
  await page.locator('.total-row').getByText('Total unavailable').waitFor()
  assert.equal(await page.locator('input[value="card"]').isChecked(), true)
  assert.equal(quotes.at(-1).address_id, 8)
  assert.equal(quotes.at(-1).payment_method, 'card')
  assert.equal(await page.getByRole('button', { name: 'Proceed to payment' }).isDisabled(), true)

  await page.addInitScript(() => sessionStorage.removeItem('customerToken'))
  await page.goto(customer + '/payment-result?statusCode=1&status=SUCCESS')
  await page.getByText(/session could not be recovered/).waitFor()
  assert.equal(await page.getByText('Your payment has been verified.').count(), 0)
  await page.evaluate(token => localStorage.setItem('southWestGuestPaymentRecovery', JSON.stringify({
    orderId: '10', principal: { type: 'recovery', token }
  })), token)
  await page.goto(customer + '/payment-result?status=cancelled')
  await page.getByText(/Your payment is being verified/).waitFor()
  await page.getByText(/This checkout started a while ago/).waitFor()
  await page.getByText(/cannot confirm that the payment session has ended/).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Continue Checkout' }).count(), 0)
  assert.equal(await page.getByText(/LKR 290\.00 paid/).count(), 0)
  settled = true
  await page.reload()
  await page.getByText(/LKR 290\.00 paid/).waitFor()
  assert.equal(await page.getByText(/This checkout started a while ago/).count(), 0)
  assert.equal(await page.getByText(/cannot confirm that the payment session has ended/).count(), 0)
  assert.equal(await page.getByRole('link', { name: 'View order' }).count(), 0)
  await page.evaluate(token => sessionStorage.setItem('southWestPendingGatewayPayment', JSON.stringify({
    orderId: '11', principal: { type: 'guest', token }
  })), token)
  await page.goto(customer + '/payment-result?status=cancelled')
  await page.getByText(/No payment session has been confirmed/).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Continue Checkout' }).count(), 0)
  await page.goto(customer + '/payment-result')
  await page.getByRole('button', { name: 'Continue Checkout' }).waitFor()
  assert.deepEqual(sessionRequests, [])
})

test('compiled result page starts only the authorized replacement for each checkout principal', options, async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN, args: ['--disable-background-networking']
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const provider = 'https://sandboxipgpayment.payable.lk'
  let outcome = 'unknown'
  const posts = []

  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === customer && req.resourceType() === 'document') {
      return route.fulfill({ path: fileURLToPath(new URL('index.html', dist)) })
    }
    if (url.origin === customer && url.pathname.startsWith('/assets/')) {
      return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), dist)) })
    }
    if (url.origin === provider) return route.fulfill({ body: 'Intercepted hosted checkout fixture' })
    if (url.origin !== api) return route.fulfill({ status: 204 })
    const headers = { 'access-control-allow-origin': customer, 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS' }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const match = url.pathname.match(/^\/api\/gateway\/(guest|customer)\/orders\/(12|13)\/(status|session|recovery)$/)
    if (!match) return route.fulfill({ status: 200, headers, json: { data: [] } })
    const [, principal, id, operation] = match
    if (principal === 'guest') assert.equal(req.headers()['x-guest-checkout-token'], token)
    else assert.equal(req.headers().authorization, 'Bearer fixture-customer')
    if (operation === 'recovery') {
      return route.fulfill({ headers, json: { orderId: id, recoveryToken: 'b'.repeat(64),
        expiresAt: new Date(Date.now() + 60000).toISOString() } })
    }
    if (operation === 'session') {
      posts.push({ principal, id, body: req.postDataJSON() })
      return route.fulfill({ headers, json: { status: 'awaiting_payment',
        retainGuestCheckoutContext: principal === 'guest', paymentPage: provider + '/ipg/sandbox/?uid=fixture-' + id } })
    }
    return route.fulfill({ headers, json: {
      orderId: id, orderStatus: 'pending', orderPaymentStatus: 'unpaid',
      paymentStatus: outcome === 'unknown' ? 'pending' : 'failed',
      gatewayStatus: outcome === 'unknown' ? 'unknown' : 'terminal_failure',
      continuation: outcome === 'eligible'
        ? { action: 'dispatch_replacement', reason: 'REPLACEMENT_AVAILABLE', attemptId: id === '12' ? '41' : '42' }
        : { action: 'none', reason: outcome === 'unknown' ? 'EARLIER_ATTEMPT_UNRESOLVED' : 'REQUOTE_REQUIRED' }
    } })
  })

  await page.goto(customer + '/payment-result')
  await page.evaluate(token => sessionStorage.setItem('southWestPendingGatewayPayment', JSON.stringify({
    orderId: '12', principal: { type: 'guest', token }
  })), token)
  await page.goto(customer + '/payment-result?status=cancelled')
  await page.getByText(/earlier payment session may still succeed/i).waitFor()
  const replacement = page.getByRole('button', { name: 'Start replacement payment' })
  assert.equal(await replacement.count(), 0)
  assert.equal(posts.length, 0)
  outcome = 'requote'
  await page.getByRole('button', { name: 'Check payment status' }).click()
  await page.getByRole('link', { name: 'Review products for a new checkout' }).waitFor()
  assert.equal(await replacement.count(), 0)
  outcome = 'eligible'
  await page.getByRole('button', { name: 'Check payment status' }).click()
  await replacement.click()
  await page.getByText('Intercepted hosted checkout fixture').waitFor()
  assert.deepEqual(posts[0], { principal: 'guest', id: '12', body: { replacementAttemptId: '41' } })

  await page.goto(customer + '/payment-result')
  assert.ok(await page.evaluate(() => sessionStorage.getItem('southWestPendingGatewayPayment')))
  await page.evaluate(() => sessionStorage.setItem('customerToken', 'fixture-customer'))
  await page.goto(customer + '/payment-result?orderId=13')
  await replacement.click()
  await page.getByText('Intercepted hosted checkout fixture').waitFor()
  assert.deepEqual(posts, [
    { principal: 'guest', id: '12', body: { replacementAttemptId: '41' } },
    { principal: 'customer', id: '13', body: { replacementAttemptId: '42' } }
  ])
})
