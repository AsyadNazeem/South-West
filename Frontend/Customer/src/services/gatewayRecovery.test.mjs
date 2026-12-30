import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(
  new URL('./gatewayPayment.js', import.meta.url),
  'utf8'
)

const { createGatewayPaymentApi } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(source).toString('base64')
)

const guest = {
  type: 'guest',
  token: 'a'.repeat(64)
}

const recovery = {
  type: 'recovery',
  token: 'b'.repeat(64)
}

function fixture({
  enabled = true,
  changes = {}
} = {}) {
  const calls = []

  const gateway = createGatewayPaymentApi({
    async post(path, body, config) {
      calls.push({
        method: 'POST',
        path,
        body,
        config
      })

      return {
        data: {
          orderId: '10',
          recoveryToken: recovery.token,
          expiresAt: new Date(
            Date.now() + 86400000
          ).toISOString(),
          ...changes
        }
      }
    },

    async get(path, config) {
      calls.push({
        method: 'GET',
        path,
        config
      })

      return {
        data: {
          orderId: '10',
          orderStatus: 'pending',
          paymentStatus: 'pending',
          orderPaymentStatus: 'unpaid',
          gatewayStatus: 'awaiting_payment'
        }
      }
    }
  }, { enabled })

  return { gateway, calls }
}

test('guest issues recovery through checkout header', async () => {
  const { gateway, calls } = fixture()

  const result = await gateway.issueRecovery(
    '10',
    guest
  )

  assert.deepEqual(result, recovery)

  assert.deepEqual(calls, [{
    method: 'POST',
    path: '/gateway/guest/orders/10/recovery',
    body: {},
    config: {
      headers: {
        'X-Guest-Checkout-Token': guest.token
      }
    }
  }])
})

test('recovery status uses dedicated authorization header', async () => {
  const { gateway, calls } = fixture()

  const status = await gateway.getStatus(
    '10',
    recovery
  )

  assert.equal(status.orderId, '10')

  assert.deepEqual(calls, [{
    method: 'GET',
    path: '/gateway/recovery/orders/10/status',
    config: {
      headers: {
        'X-Gateway-Recovery-Token': recovery.token
      }
    }
  }])
})

test('recovery credential cannot initiate payment', async () => {
  const { gateway, calls } = fixture()

  await assert.rejects(
    gateway.createSession('10', recovery),
    { code: 'RECOVERY_READ_ONLY' }
  )

  assert.equal(calls.length, 0)
})

test('non-guest principals cannot issue recovery', async () => {
  const { gateway, calls } = fixture()

  for (const principal of [
    recovery,
    { type: 'customer' },
    null
  ]) {
    await assert.rejects(
      gateway.issueRecovery('10', principal),
      { code: 'GUEST_AUTH_REQUIRED' }
    )
  }

  assert.equal(calls.length, 0)
})

test('invalid recovery responses are rejected', async () => {
  for (const changes of [
    { orderId: '11' },
    { recoveryToken: 'invalid' },
    { recoveryToken: null },
    { expiresAt: 'invalid' },
    { expiresAt: '2000-01-01T00:00:00.000Z' }
  ]) {
    const { gateway, calls } = fixture({
      changes
    })

    await assert.rejects(
      gateway.issueRecovery('10', guest),
      { code: 'INVALID_RECOVERY_RESPONSE' }
    )

    assert.equal(calls.length, 1)
  }
})

test('disabled gateway blocks recovery network requests', async () => {
  const { gateway, calls } = fixture({
    enabled: false
  })

  await assert.rejects(
    gateway.issueRecovery('10', guest),
    { code: 'GATEWAY_UNAVAILABLE' }
  )

  await assert.rejects(
    gateway.getStatus('10', recovery),
    { code: 'GATEWAY_UNAVAILABLE' }
  )

  assert.equal(calls.length, 0)
})
