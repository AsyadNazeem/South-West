import test from 'node:test'
import assert from 'node:assert/strict'
import { createPaymentFlow } from './gatewayPaymentFlow.js'

const customer = { type: 'customer' }

const hosted =
  'https://sandboxipgpayment.payable.lk/ipg/sandbox/?uid=test'

test('an unrelated pending order is preserved and the new checkout redirects once', async () => {
  const f = fixture()
  const key = 'southWestPendingGatewayPayment'
  const previous = JSON.stringify({ orderId: '28', principal: customer })
  f.values.set(key, previous)

  assert.equal(f.flow.canStartCheckout(), true)
  await f.flow.start('29', customer)
  assert.equal(f.values.get(`${key}:28`), previous)
  assert.equal(JSON.parse(f.values.get(key)).orderId, '29')
  assert.deepEqual(f.redirects, [hosted])
  await assert.rejects(f.flow.start('29', customer), /PAYMENT_REVIEW_REQUIRED/)
  await assert.rejects(f.flow.start('28', customer), /PAYMENT_REVIEW_REQUIRED/)
  assert.deepEqual(f.calls.map(call => call.slice(0, 2)), [
    ['POST', '/gateway/customer/orders/29/session']
  ])
})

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

test('a fresh payment result flow reads confirmation from the backend after a pending refresh', async () => {
  const f = fixture()
  await f.flow.start('10', customer)
  assert.deepEqual(await createPaymentFlow(f.options).refresh(), {
    state: 'awaiting_payment', orderId: '10'
  })
  f.api.get = async () => ({ data: {
    orderId: '10', orderStatus: 'pending', paymentStatus: 'paid',
    orderPaymentStatus: 'paid', gatewayStatus: 'confirmed'
  } })
  assert.deepEqual(await createPaymentFlow(f.options).refresh(), {
    state: 'confirmed', orderId: '10'
  })
  assert.equal(f.calls.filter(([method]) => method === 'POST').length, 1)
  assert.deepEqual(f.redirects, [hosted])
})

test('a resumed payment result exposes verified receipt details only after settlement', async () => {
  const f = fixture()
  await f.flow.start('10', customer)
  const receipt = { orderReference: 'SW-10', amount: '130.00', currency: 'LKR', canViewOrder: true }
  const status = {
    orderId: '10', orderStatus: 'pending', paymentStatus: 'pending',
    orderPaymentStatus: 'unpaid', gatewayStatus: 'pending_verification', receipt
  }
  f.api.get = async () => ({ data: status })
  assert.deepEqual(await createPaymentFlow(f.options).refresh(), {
    state: 'pending_verification', orderId: '10'
  })
  Object.assign(status, {
    paymentStatus: 'paid', orderPaymentStatus: 'paid', gatewayStatus: 'confirmed'
  })
  assert.deepEqual(await createPaymentFlow(f.options).refresh(), {
    state: 'confirmed', orderId: '10', receipt
  })
})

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

function recoveryFixture({
  enabled = true,
  outcome = 'confirmed',
  paymentStatus = 'paid',
  orderPaymentStatus = 'paid',
  responseOrderId = '42',
  authorizationError = false,
  malformed = false,
  changeContext = false,
  removeError = false
} = {}) {
  const key = 'southWestPendingGatewayPayment'

  let value = malformed
    ? 'invalid-json'
    : JSON.stringify({
        orderId: '42',
        principal: { type: 'customer' }
      })

  let reads = 0
  let removals = 0

  const storage = {
    getItem(name) {
      assert.equal(name, key)
      return value
    },
    removeItem(name) {
      assert.equal(name, key)

      if (removeError) {
        throw new Error('Storage unavailable')
      }

      removals++
      value = null
    }
  }

  const flow = createPaymentFlow({
    enabled,
    storage,
    api: {
      async get() {
        reads++

        if (authorizationError) {
          throw Object.assign(new Error('Unauthorized'), {
            response: { status: 401 }
          })
        }

        if (changeContext) {
          value = JSON.stringify({
            orderId: '99',
            principal: { type: 'customer' }
          })
        }

        return {
          data: {
            orderId: responseOrderId,
            orderStatus: 'pending',
            paymentStatus,
            orderPaymentStatus,
            gatewayStatus: outcome
          }
        }
      },
      post() {
        assert.fail('Recovery must never dispatch payment')
      }
    }
  })

  return {
    flow,
    reads: () => reads,
    removals: () => removals,
    value: () => value
  }
}

test('verified completed payment can be acknowledged', async () => {
  const f = recoveryFixture()

  assert.deepEqual(
    await f.flow.acknowledgeCompleted(),
    { cleared: true, state: 'confirmed' }
  )

  assert.equal(f.reads(), 1)
  assert.equal(f.removals(), 1)
  assert.equal(f.flow.hasPendingPayment(), false)
})

test('ordinary refresh does not clear payment context', async () => {
  const f = recoveryFixture()

  assert.equal((await f.flow.refresh()).state, 'confirmed')
  assert.equal(f.removals(), 0)
  assert.equal(f.flow.hasPendingPayment(), true)
})

test('acknowledgement performs fresh verification', async () => {
  const f = recoveryFixture()

  await f.flow.refresh()
  await f.flow.acknowledgeCompleted()

  assert.equal(f.reads(), 2)
})

test('unknown outcome cannot clear context', async () => {
  const f = recoveryFixture({ outcome: 'unknown' })

  assert.equal(
    (await f.flow.acknowledgeCompleted()).cleared,
    false
  )

  assert.equal(f.removals(), 0)
})

test('awaiting payment cannot clear context', async () => {
  const f = recoveryFixture({
    outcome: 'awaiting_payment',
    paymentStatus: 'pending',
    orderPaymentStatus: 'unpaid'
  })

  assert.equal(
    (await f.flow.acknowledgeCompleted()).cleared,
    false
  )

  assert.equal(f.removals(), 0)
})

test('failed attempt cannot clear context', async () => {
  const f = recoveryFixture({ outcome: 'failed' })

  assert.equal(
    (await f.flow.acknowledgeCompleted()).cleared,
    false
  )

  assert.equal(f.removals(), 0)
})

test('expired authorization retains context', async () => {
  const f = recoveryFixture({ authorizationError: true })

  assert.equal(
    (await f.flow.refresh()).state,
    'authorization_required'
  )

  assert.deepEqual(
    await f.flow.acknowledgeCompleted(),
    { cleared: false, state: 'authorization_required' }
  )

  assert.equal(f.removals(), 0)
})

test('disabled gateway cannot acknowledge payment', async () => {
  const f = recoveryFixture({ enabled: false })

  assert.equal(
    (await f.flow.acknowledgeCompleted()).cleared,
    false
  )

  assert.equal(f.reads(), 0)
  assert.equal(f.removals(), 0)
})

test('corrupted recovery context requires review', async () => {
  const f = recoveryFixture({ malformed: true })

  assert.equal(
    (await f.flow.refresh()).state,
    'under_review'
  )

  assert.equal(
    (await f.flow.acknowledgeCompleted()).cleared,
    false
  )

  assert.equal(f.reads(), 0)
  assert.equal(f.removals(), 0)
})

test('mismatched order cannot clear context', async () => {
  const f = recoveryFixture({ responseOrderId: '99' })

  assert.equal(
    (await f.flow.acknowledgeCompleted()).cleared,
    false
  )

  assert.equal(f.removals(), 0)
})

test('changed context cannot be removed by stale response', async () => {
  const f = recoveryFixture({ changeContext: true })

  assert.equal(
    (await f.flow.acknowledgeCompleted()).cleared,
    false
  )

  assert.equal(f.removals(), 0)
  assert.equal(JSON.parse(f.value()).orderId, '99')
})

test('refund requires confirmed gateway attempt', async () => {
  const f = recoveryFixture({
    outcome: 'unknown',
    paymentStatus: 'refunded',
    orderPaymentStatus: 'refunded'
  })

  assert.equal(
    (await f.flow.refresh()).state,
    'under_review'
  )

  assert.equal(
    (await f.flow.acknowledgeCompleted()).cleared,
    false
  )
})

test('verified refund can clear completed context', async () => {
  const f = recoveryFixture({
    paymentStatus: 'refunded',
    orderPaymentStatus: 'refunded'
  })

  assert.deepEqual(
    await f.flow.acknowledgeCompleted(),
    { cleared: true, state: 'refunded' }
  )
})

test('verified partial refund can clear completed context', async () => {
  const f = recoveryFixture({
    paymentStatus: 'partially_refunded',
    orderPaymentStatus: 'partially_refunded'
  })

  assert.deepEqual(
    await f.flow.acknowledgeCompleted(),
    { cleared: true, state: 'partially_refunded' }
  )
})

test('storage removal failure retains review state', async () => {
  const f = recoveryFixture({ removeError: true })

  assert.deepEqual(
    await f.flow.acknowledgeCompleted(),
    { cleared: false, state: 'under_review' }
  )

  assert.equal(f.flow.hasPendingPayment(), true)
})

test('silent session storage loss prevents cleanup and session dispatch', async () => {
  const f = fixture()
  f.options.storage.setItem = () => {}
  await assert.rejects(f.flow.start('10', customer, () => assert.fail('premature cleanup')), /PAYMENT_REVIEW_REQUIRED/)
  assert.deepEqual(f.calls, [])
})

test('interruption during cart cleanup leaves durable recovery before dispatch', async () => {
  const f = fixture()
  await assert.rejects(f.flow.start('10', customer, () => {
    assert.equal(f.flow.hasPendingPayment(), true)
    throw Error('interrupted')
  }), /interrupted/)
  const restarted = createPaymentFlow(f.options)
  assert.equal(restarted.hasPendingPayment(), true)
  await assert.rejects(restarted.start('10', customer), /PAYMENT_REVIEW_REQUIRED/)
  assert.deepEqual(f.calls, [])
})

test('only an explicitly configured local development fixture can offer cards', async () => {
  const { localGatewayEnabled } = await import('./gatewayPayment.js')
  const env = { DEV: true, MODE: 'gateway-test', VITE_PAYABLE_SANDBOX: 'true', VITE_API_URL: '/api' }
  assert.equal(localGatewayEnabled(env, '127.0.0.1'), true)
  assert.equal(localGatewayEnabled(env, 'shop.example'), false)
  for (const override of [{ DEV: false }, { MODE: 'development' }, { VITE_PAYABLE_SANDBOX: 'false' },
    { VITE_API_URL: 'https://api.example/api' }]) {
    assert.equal(localGatewayEnabled({ ...env, ...override }, 'localhost'), false)
  }
})

test('terminal outcomes remain under review and an outage retains the order', async () => {
  const f = fixture()
  await f.flow.start('10', customer)
  for (const reason of ['failed', 'cancelled', 'expired']) {
    f.api.get = async () => ({ data: { orderId: '10', paymentStatus: 'pending',
      orderPaymentStatus: 'unpaid', gatewayStatus: reason } })
    assert.deepEqual(await f.flow.refresh(), { state: 'under_review', orderId: '10', reason })
  }
  f.api.get = async () => { throw Object.assign(new Error(), { response: { status: 503 } }) }
  assert.deepEqual(await f.flow.refresh(), { state: 'unavailable' })
  assert.equal(f.flow.hasPendingPayment(), true)
})

test('explicit resume dispatches once only for an authenticated unstarted order', async () => {
  const f = fixture()
  f.values.set('southWestPendingGatewayPayment', JSON.stringify({
    orderId: '10',
    principal: customer
  }))
  f.api.get = async (...args) => {
    f.calls.push(['GET', ...args])
    return { data: {
      orderId: '10',
      orderStatus: 'pending',
      paymentStatus: 'pending',
      orderPaymentStatus: 'unpaid',
      gatewayStatus: 'not_started',
      continuation: { action: 'dispatch_first', reason: 'FIRST_DISPATCH_AVAILABLE' }
    } }
  }

  assert.equal(f.flow.canResumeUnstarted(), true)
  assert.deepEqual(await f.flow.resumeUnstarted(), {
    state: 'awaiting_payment',
    started: true
  })
  assert.deepEqual(f.calls.map(call => call[0]), ['GET', 'POST'])
  assert.equal(f.calls[1][1], '/gateway/customer/orders/10/session')
  assert.deepEqual(f.redirects, [hosted])
})

test('resume refuses non-pending or already-started status without dispatch', async () => {
  const f = fixture()
  f.values.set('southWestPendingGatewayPayment', JSON.stringify({
    orderId: '10',
    principal: customer
  }))
  f.api.get = async (...args) => {
    f.calls.push(['GET', ...args])
    return { data: {
      orderId: '10',
      orderStatus: 'pending',
      paymentStatus: 'pending',
      orderPaymentStatus: 'unpaid',
      gatewayStatus: 'unknown'
    } }
  }

  assert.deepEqual(await f.flow.resumeUnstarted(), {
    state: 'under_review',
    started: false
  })
  assert.deepEqual(f.calls.map(call => call[0]), ['GET'])
  assert.deepEqual(f.redirects, [])
})

test('registered continuation after refresh requires explicit backend eligibility and saves return context', async () => {
  const f = fixture()
  let continuation
  f.api.get = async () => ({ data: {
    orderId: '10', orderStatus: 'pending', paymentStatus: 'pending', orderPaymentStatus: 'unpaid',
    gatewayStatus: 'not_started', continuation
  } })
  assert.equal((await f.flow.resumeUnstarted('10')).started, false)
  assert.equal(f.calls.length, 0)
  continuation = { action: 'dispatch_first', reason: 'FIRST_DISPATCH_AVAILABLE' }
  assert.equal((await f.flow.resumeUnstarted('10')).started, true)
  assert.equal(JSON.parse(f.values.get('southWestPendingGatewayPayment')).orderId, '10')
  assert.deepEqual(f.redirects, [hosted])
})

test('order history status check reads an existing awaiting payment without dispatch', async () => {
  const f = fixture()
  f.api.get = async (...args) => {
    f.calls.push(['GET', ...args])
    return {
      data: {
        orderId: '28',
        orderStatus: 'pending',
        paymentStatus: 'pending',
        orderPaymentStatus: 'unpaid',
        gatewayStatus: 'awaiting_payment'
      }
    }
  }

  assert.deepEqual(await f.flow.checkCustomerOrder('28'), {
    state: 'awaiting_payment',
    orderId: '28'
  })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0][0], 'GET')
  assert.equal(f.calls[0][1], '/gateway/customer/orders/28/status')
})

test('read-only guest recovery context cannot resume payment', async () => {
  const f = fixture()
  f.values.set('southWestPendingGatewayPayment', JSON.stringify({
    orderId: '10',
    principal: { type: 'recovery', token: 'a'.repeat(64) }
  }))

  assert.equal(f.flow.canResumeUnstarted(), false)
  await assert.rejects(f.flow.resumeUnstarted(), /PAYMENT_REVIEW_REQUIRED/)
  assert.deepEqual(f.calls, [])
})
