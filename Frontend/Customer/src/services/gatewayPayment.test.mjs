import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// Load the ES module without changing the package type.
const source = await readFile(
  new URL('./gatewayPayment.js', import.meta.url),
  'utf8'
)

const {
  createGatewayPaymentApi,
  validateHostedPaymentUrl,
  paymentDisplayState
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(source).toString('base64')
)

const customer = { type: 'customer' }

const guest = {
  type: 'guest',
  token: 'a'.repeat(64)
}

const hosted =
  'https://sandboxipgpayment.payable.lk/ipg/sandbox/?uid=test-uid'

function fixture() {
  const calls = []

  const api = {
    async post(...args) {
      calls.push(['POST', ...args])

      return {
        data: {
          status: 'awaiting_payment',
          paymentPage: hosted
        }
      }
    },

    async get(...args) {
      calls.push(['GET', ...args])

      return {
        data: {
          orderId: '10',
          paymentStatus: 'pending',
          orderPaymentStatus: 'unpaid',
          gatewayStatus: 'awaiting_payment'
        }
      }
    }
  }

  return {
    calls,
    api,
    gateway: createGatewayPaymentApi(
      api,
      { enabled: true }
    )
  }
}

test('gateway is disabled by default', async () => {
  const f = fixture()
  const gateway = createGatewayPaymentApi(f.api)

  await assert.rejects(
    gateway.createSession('10', customer),
    { code: 'GATEWAY_UNAVAILABLE' }
  )

  assert.equal(f.calls.length, 0)
})

test('customer session sends no financial fields', async () => {
  const f = fixture()

  const result = await f.gateway.createSession(
    '10',
    { ...customer, amount: '0.01' }
  )

  assert.deepEqual(f.calls[0], [
    'POST',
    '/gateway/customer/orders/10/session',
    {},
    {}
  ])

  assert.equal(result.paymentPage, hosted)
})

test('guest token is sent in header only', async () => {
  const f = fixture()

  await f.gateway.createSession('10', guest)

  assert.deepEqual(f.calls[0], [
    'POST',
    '/gateway/guest/orders/10/session',
    {},
    {
      headers: {
        'X-Guest-Checkout-Token': guest.token
      }
    }
  ])
})

test('invalid guest token blocks requests', async () => {
  const f = fixture()

  await assert.rejects(
    f.gateway.createSession('10', {
      type: 'guest',
      token: 'invalid'
    }),
    { code: 'GUEST_AUTH_REQUIRED' }
  )

  assert.equal(f.calls.length, 0)
})

test('invalid order identifiers are rejected', async () => {
  const f = fixture()

  for (const id of [
    '../10', '0', '-1', '10?token=x',
    null, 9007199254740992
  ]) {
    await assert.rejects(
      f.gateway.createSession(id, customer),
      { code: 'INVALID_ORDER' }
    )
  }

  assert.equal(f.calls.length, 0)
})

test('valid hosted URL is accepted', () => {
  assert.equal(
    validateHostedPaymentUrl(hosted),
    hosted
  )
})

test('unsafe hosted URLs are rejected', () => {
  for (const url of [
    'http://sandboxipgpayment.payable.lk/ipg/sandbox/payment?uid=x',
    'https://evil.example/ipg/sandbox/payment?uid=x',
    'https://sandboxipgpayment.payable.lk.evil.example/ipg/sandbox/payment?uid=x',
    'https://user@sandboxipgpayment.payable.lk/ipg/sandbox/payment?uid=x',
    'https://sandboxipgpayment.payable.lk:444/ipg/sandbox/payment?uid=x',
    'https://sandboxipgpayment.payable.lk/ipg/pro/payment?uid=x',
    'https://sandboxipgpayment.payable.lk/ipg/sandbox/payment',
    hosted + '&uid=duplicate',
    hosted + '#fragment',
    'javascript:alert(1)'
  ]) {
    assert.throws(
      () => validateHostedPaymentUrl(url),
      { code: 'INVALID_PAYMENT_URL' }
    )
  }
})

test('uncertain session request is not retried', async () => {
  const f = fixture()
  let attempts = 0

  f.api.post = async () => {
    attempts++
    throw new Error('Network timeout')
  }

  await assert.rejects(
    f.gateway.createSession('10', customer)
  )

  assert.equal(attempts, 1)
})

test('customer status uses read-only endpoint', async () => {
  const f = fixture()

  const result = await f.gateway.getStatus(
    '10', customer
  )

  assert.deepEqual(f.calls[0], [
    'GET',
    '/gateway/customer/orders/10/status',
    {}
  ])

  assert.equal(result.paymentStatus, 'pending')
})

test('mismatched order response is rejected', async () => {
  const f = fixture()

  f.api.get = async () => ({
    data: { orderId: '999' }
  })

  await assert.rejects(
    f.gateway.getStatus('10', customer),
    { code: 'INVALID_PAYMENT_STATUS' }
  )
})

test('only consistent confirmed state displays success', () => {
  assert.equal(paymentDisplayState({
    paymentStatus: 'paid',
    orderPaymentStatus: 'paid',
    gatewayStatus: 'confirmed'
  }), 'confirmed')
})

test('redirect success cannot confirm payment', () => {
  assert.equal(paymentDisplayState({
    success: true,
    status: 'SUCCESS'
  }), 'under_review')
})

test('conflicting financial state requires review', () => {
  assert.equal(paymentDisplayState({
    paymentStatus: 'paid',
    orderPaymentStatus: 'unpaid',
    gatewayStatus: 'confirmed'
  }), 'under_review')
})

test('unknown outcome requires review', () => {
  assert.equal(paymentDisplayState({
    paymentStatus: 'pending',
    orderPaymentStatus: 'unpaid',
    gatewayStatus: 'unknown'
  }), 'under_review')
})

test('awaiting payment is not displayed as paid', () => {
  assert.equal(paymentDisplayState({
    paymentStatus: 'pending',
    orderPaymentStatus: 'unpaid',
    gatewayStatus: 'awaiting_payment'
  }), 'awaiting_payment')
})

test('failed gateway attempt does not encourage retry', () => {
  assert.equal(paymentDisplayState({
    paymentStatus: 'pending',
    orderPaymentStatus: 'unpaid',
    gatewayStatus: 'failed'
  }), 'under_review')
})

test('refund statuses remain distinct from payment success', () => {
  for (const state of [
    'refunded', 'partially_refunded'
  ]) {
    assert.equal(paymentDisplayState({
      paymentStatus: state,
      orderPaymentStatus: state,
      gatewayStatus: 'confirmed'
    }), state)
  }
})

test('staging SDK requires an opted-in production build and exact staging origins', async () => {
  const { stagingGatewayEnabled, readCardAvailability } = await import('./gatewayPayment.js')
  const env = { MODE:'staging', PROD:true, VITE_STAGING_SDK:'true', VITE_API_URL:'https://api-staging.southwest.lk/api' }
  const origin = 'https://staging.southwest.lk'
  assert.equal(stagingGatewayEnabled(env,origin),true)
  for (const override of [{ MODE:'production' },{ PROD:false },{ VITE_STAGING_SDK:'false' },{ VITE_API_URL:'/api' }]) {
    assert.equal(stagingGatewayEnabled({...env,...override},origin),false)
  }
  assert.equal(stagingGatewayEnabled(env,'https://southwest.lk'),false)
  const availability = card => readCardAvailability({ get: async path => {
    assert.equal(path,'/gateway/availability')
    return {data:{card}}
  }})
  assert.equal(await availability(true),true)
  for (const value of ['true',false,null]) assert.equal(await availability(value),false)
  assert.equal(await readCardAvailability({get:async()=>{throw Error('offline')}}),false)
})

test('hosted SDK redirects accept only the sandbox page with one UID', () => {
  const base='https://sandboxipgpayment.payable.lk/ipg/sandbox'
  for(const path of ['', '/']) assert.equal(validateHostedPaymentUrl(base+path+'?uid=fixture'),base+path+'?uid=fixture')
  for(const suffix of ['/other?uid=x','/?uid=x&uid=x','/?uid=x&target=y','/?uid=x#fragment','/?uid=%20']) {
    assert.throws(()=>validateHostedPaymentUrl(base+suffix),/INVALID_PAYMENT_URL/)
  }
})

test('only independently verified terminal failure displays as failed', () => {
  const unpaid = { paymentStatus: 'failed', orderPaymentStatus: 'unpaid' }
  assert.equal(paymentDisplayState({ ...unpaid, gatewayStatus: 'terminal_failure' }), 'failed')
  assert.equal(paymentDisplayState({ ...unpaid, gatewayStatus: 'failed' }), 'under_review')
  assert.equal(paymentDisplayState({ ...unpaid, gatewayStatus: 'needs_reconciliation' }), 'under_review')
})

test('a failed card attempt and a verified cancellation have distinct customer states', () => {
  const unpaid = { orderPaymentStatus: 'unpaid' }
  assert.equal(paymentDisplayState({ ...unpaid, paymentStatus: 'pending', gatewayStatus: 'provider_attempt_failed' }),
    'provider_attempt_failed')
  assert.equal(paymentDisplayState({ ...unpaid, paymentStatus: 'cancelled', gatewayStatus: 'terminal_cancellation' }),
    'cancelled')
  assert.equal(paymentDisplayState({ ...unpaid, paymentStatus: 'cancelled', gatewayStatus: 'cancelled' }),
    'under_review')
})

test('real local sandbox requires explicit development opt-in and loopback API', async () => {
  const { localSandboxGatewayEnabled } = await import(
    'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
  )
  const settings = { DEV: true, MODE: 'development', VITE_PAYABLE_SANDBOX: 'true', VITE_API_URL: 'http://localhost:5002/api' }
  assert.equal(localSandboxGatewayEnabled(settings, 'http://localhost:5175'), true)
  assert.equal(localSandboxGatewayEnabled({ ...settings, VITE_PAYABLE_SANDBOX: 'false' }, 'http://localhost:5175'), false)
  assert.equal(localSandboxGatewayEnabled({ ...settings, VITE_API_URL: 'https://api-staging.southwest.lk/api' }, 'http://localhost:5175'), false)
  assert.equal(localSandboxGatewayEnabled(settings, 'https://staging.southwest.lk'), false)
})
