import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const productionEnv = {
  MODE: 'production',
  PROD: true,
  DEV: false,
  VITE_PAYABLE_LIVE: 'true',
  VITE_API_URL: 'https://api.southwest.lk/api'
}

const apiSource = readFileSync(
  new URL('./gatewayPayment.js', import.meta.url),
  'utf8'
)
  .replaceAll('import.meta.env', JSON.stringify(productionEnv))
  .replaceAll(
    'globalThis.location',
    '({ origin: "https://southwest.lk", hostname: "southwest.lk" })'
  )

const apiUrl = 'data:text/javascript;base64,' +
  Buffer.from(apiSource).toString('base64')

const flowSource = readFileSync(
  new URL('./gatewayPaymentFlow.js', import.meta.url),
  'utf8'
).replace("'./gatewayPayment.js'", JSON.stringify(apiUrl))

const { createPaymentFlow } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(flowSource).toString('base64')
)

const key = 'southWestPendingGatewayPayment'

const pending = {
  orderId: '21',
  orderStatus: 'pending',
  paymentStatus: 'pending',
  orderPaymentStatus: 'unpaid',
  gatewayStatus: 'awaiting_payment'
}

const paid = {
  ...pending,
  paymentStatus: 'paid',
  orderPaymentStatus: 'paid',
  gatewayStatus: 'confirmed'
}

function fixture({
  principal = { type: 'customer' },
  statuses = [pending, paid],
  postError = false,
  onVerifiedReceipt,
  postResult = { checked: true, settled: true }
} = {}) {
  const calls = []

  const values = new Map([
    [key, JSON.stringify({ orderId: '21', principal })]
  ])

  let index = 0

  const storage = {
    getItem: name => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, value),
    removeItem: name => values.delete(name)
  }

  const api = {
    async get(path, config) {
      calls.push({ method: 'GET', path, config })

      return {
        data: statuses[Math.min(index++, statuses.length - 1)]
      }
    },

    async post(path, body, config) {
      calls.push({ method: 'POST', path, body, config })

      if (postError) throw new Error('Provider unavailable')

      return { data: postResult }
    }
  }

  const flow = createPaymentFlow({
    api,
    storage,
    onVerifiedReceipt,
    enabled: true
  })

  return { flow, calls }
}

test('pending customer payment triggers immediate verification', async () => {
  const f = fixture()
  const result = await f.flow.refresh({ verify: true })

  assert.equal(result.state, 'confirmed')

  assert.deepEqual(
    f.calls.map(call => call.method),
    ['GET', 'POST', 'GET']
  )

  assert.equal(
    f.calls[1].path,
    '/gateway/customer/orders/21/verify'
  )

  assert.deepEqual(f.calls[1].body, {})
})

test('POST success alone never displays payment as paid', async () => {
  const f = fixture({
    statuses: [pending, pending]
  })

  const result = await f.flow.refresh({ verify: true })

  assert.equal(result.state, 'awaiting_payment')
})

test('verification outage retains pending status', async () => {
  const f = fixture({ postError: true })

  const result = await f.flow.refresh({ verify: true })

  assert.equal(result.state, 'awaiting_payment')
})

test('already paid order makes no verification request', async () => {
  const f = fixture({ statuses: [paid] })

  const result = await f.flow.refresh({ verify: true })

  assert.equal(result.state, 'confirmed')
  assert.equal(f.calls.length, 1)
})

test('ordinary read-only refresh remains read-only', async () => {
  const f = fixture()

  await f.flow.refresh()

  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].method, 'GET')
})

test('recovery principal cannot trigger verification', async () => {
  const f = fixture({
    principal: {
      type: 'recovery',
      token: 'a'.repeat(64)
    }
  })

  await f.flow.refresh({ verify: true })

  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].method, 'GET')
})

test('guest verification uses authorized header', async () => {
  const token = 'a'.repeat(64)

  const f = fixture({
    principal: { type: 'guest', token }
  })

  await f.flow.refresh({ verify: true })

  assert.equal(
    f.calls[1].path,
    '/gateway/guest/orders/21/verify'
  )

  assert.equal(
    f.calls[1].config.headers['X-Guest-Checkout-Token'],
    token
  )

  assert.deepEqual(f.calls[1].body, {})
})

test('reconciliation conflict prevents automatic verification', async () => {
  const f = fixture({
    statuses: [{
      ...pending,
      reconciliationRequired: true
    }]
  })

  await f.flow.refresh({ verify: true })

  assert.equal(f.calls.length, 1)
})

test('unstarted order cannot trigger verification', async () => {
  const f = fixture({
    statuses: [{
      ...pending,
      gatewayStatus: 'not_started'
    }]
  })

  await f.flow.refresh({ verify: true })

  assert.equal(f.calls.length, 1)
})

test('order-specific status page can verify pending payment', async () => {
  const f = fixture()

  const result = await f.flow.checkCustomerOrder(
    '21', { verify: true }
  )

  assert.equal(result.state, 'confirmed')

  assert.deepEqual(
    f.calls.map(call => call.method),
    ['GET', 'POST', 'GET']
  )
})

test('measurement receives only the receipt from an authorized confirmed status', async () => {
  const receipt = { orderReference: 'SW-21', amount: '90.00', currency: 'LKR' }
  const observed = []
  const { flow } = fixture({
    statuses: [
      { ...pending, receipt },
      { ...paid, paymentStatus: 'refunded', orderPaymentStatus: 'refunded', receipt },
      { ...paid, receipt },
    ],
    postResult: { settled: true, receipt },
    onVerifiedReceipt(status) {
      observed.push(status.receipt.amount)
      throw new Error('Tracking unavailable')
    },
  })

  assert.equal((await flow.refresh({ verify: true })).state, 'refunded')
  assert.deepEqual(observed, [])
  assert.equal((await flow.refresh()).state, 'confirmed')
  assert.deepEqual(observed, ['90.00'])
})
