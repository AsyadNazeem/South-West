import test from 'node:test'
import assert from 'node:assert/strict'
import { createPaymentFlow } from './gatewayPaymentFlow.js'

const customer = { type: 'customer' }

const hosted =
  'https://sandboxipgpayment.payable.lk/ipg/sandbox/payment?uid=test'

function fixture(enabled = true) {
  const values = new Map()
  const calls = []
  const redirects = []

  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  }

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

  const options = {
    api,
    storage,
    enabled,
    navigate: url => redirects.push(url)
  }

  return {
    api, calls, values, redirects, options,
    flow: createPaymentFlow(options)
  }
}

test('disabled flow cannot dispatch', async () => {
  const f = fixture(false)

  await assert.rejects(
    f.flow.start('10', customer),
    /GATEWAY_UNAVAILABLE/
  )

  assert.equal(f.calls.length, 0)
  assert.equal(f.redirects.length, 0)
  assert.equal(f.values.size, 0)
})

test('disabled status performs no request', async () => {
  const f = fixture(false)

  assert.deepEqual(
    await f.flow.refresh(),
    { state: 'unavailable' }
  )

  assert.equal(f.calls.length, 0)
})

test('missing context does not imply payment success', async () => {
  const f = fixture()

  assert.deepEqual(
    await f.flow.refresh(),
    { state: 'context_missing' }
  )
})

test('context is saved before session dispatch', async () => {
  const f = fixture()
  const post = f.api.post

  f.api.post = async (...args) => {
    assert.equal(f.values.size, 1)
    return post(...args)
  }

  await f.flow.start('10', customer)

  assert.deepEqual(f.redirects, [hosted])
})

test('unknown dispatch outcome retains context', async () => {
  const f = fixture()

  f.api.post = async () => {
    throw new Error('Timeout')
  }

  await assert.rejects(f.flow.start('10', customer))

  assert.equal(f.values.size, 1)
  assert.equal(f.redirects.length, 0)

  await assert.rejects(
    f.flow.start('10', customer),
    /PAYMENT_REVIEW_REQUIRED/
  )
})

test('concurrent starts do not dispatch twice', async () => {
  const f = fixture()

  const results = await Promise.allSettled([
    f.flow.start('10', customer),
    f.flow.start('10', customer)
  ])

  assert.equal(
    results.filter(x => x.status === 'fulfilled').length,
    1
  )

  assert.equal(f.calls.length, 1)
})

test('return status uses read-only request', async () => {
  const f = fixture()

  await f.flow.start('10', customer)

  const restored = createPaymentFlow(f.options)

  assert.deepEqual(await restored.refresh(), {
    state: 'awaiting_payment',
    orderId: '10'
  })

  assert.equal(f.calls[1][0], 'GET')
})

test('expired authorization requires review', async () => {
  const f = fixture()

  await f.flow.start('10', {
    type: 'guest',
    token: 'a'.repeat(64)
  })

  f.api.get = async () => {
    throw new Error('Unauthorized')
  }

  assert.deepEqual(
    await f.flow.refresh(),
    { state: 'under_review' }
  )
})

test('unsafe redirect is blocked', async () => {
  const f = fixture()

  f.api.post = async () => ({
    data: {
      status: 'awaiting_payment',
      paymentPage: 'https://evil.example'
    }
  })

  await assert.rejects(f.flow.start('10', customer))
  assert.equal(f.redirects.length, 0)
})

test('invalid guest identity is not persisted', async () => {
  const f = fixture()

  await assert.rejects(f.flow.start('10', {
    type: 'guest',
    token: 'invalid'
  }))

  assert.equal(f.values.size, 0)
  assert.equal(f.calls.length, 0)
})

test('storage failure prevents dispatch', async () => {
  const f = fixture()

  f.options.storage.setItem = () => {
    throw new Error('Storage unavailable')
  }

  await assert.rejects(f.flow.start('10', customer))
  assert.equal(f.calls.length, 0)
})

test('unresolved context is detected before another checkout', () => {
  const flow = createPaymentFlow({
    api: {},
    storage: {
      getItem() {
        return '{"orderId":"42","principal":{"type":"customer"}}'
      }
    },
    enabled: true
  })

  assert.equal(flow.hasPendingPayment(), true)
})

test('missing context permits normal checkout', () => {
  const flow = createPaymentFlow({
    api: {},
    storage: {
      getItem() {
        return null
      }
    },
    enabled: true
  })

  assert.equal(flow.hasPendingPayment(), false)
})

test('corrupt context blocks another payment dispatch', async () => {
  const flow = createPaymentFlow({
    api: {
      post() {
        assert.fail('Unexpected payment dispatch')
      }
    },
    storage: {
      getItem() {
        return 'invalid-json'
      }
    },
    enabled: true
  })

  assert.equal(flow.hasPendingPayment(), true)

  await assert.rejects(
    flow.start('42', { type: 'customer' }),
    /PAYMENT_REVIEW_REQUIRED/
  )
})
