import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const apiSource = await readFile(
  new URL('./gatewayPayment.js', import.meta.url),
  'utf8'
)

const apiUrl =
  'data:text/javascript;base64,' +
  Buffer.from(apiSource).toString('base64')

const flowSource = (
  await readFile(
    new URL('./gatewayPaymentFlow.js', import.meta.url),
    'utf8'
  )
).replace('./gatewayPayment.js', apiUrl)

const { createPaymentFlow } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(flowSource).toString('base64')
)

const recoveryKey = 'southWestGuestPaymentRecovery'
const sessionKey = 'southWestPendingGatewayPayment'

const guest = {
  type: 'guest',
  token: 'a'.repeat(64)
}

const recovery = {
  type: 'recovery',
  token: 'b'.repeat(64)
}

function memoryStorage() {
  const values = new Map()

  return {
    getItem(key) {
      return values.get(key) ?? null
    },
    setItem(key, value) {
      values.set(key, String(value))
    },
    removeItem(key) {
      values.delete(key)
    }
  }
}

function fixture(options = {}) {
  const calls = []
  const redirects = []

  const storage = memoryStorage()
  const recoveryStorage = memoryStorage()

  const status = {
    orderId: '10',
    orderStatus: 'pending',
    paymentStatus: 'pending',
    orderPaymentStatus: 'unpaid',
    gatewayStatus: 'awaiting_payment'
  }

  const api = {
    async post(path, body, config) {
      calls.push({ method: 'POST', path, config })

      if (path.endsWith('/recovery')) {
        if (options.issueFails) {
          throw new Error('ISSUE_FAILED')
        }

        return {
          data: {
            orderId: '10',
            recoveryToken: recovery.token,
            expiresAt: new Date(
              Date.now() + 86400000
            ).toISOString()
          }
        }
      }

      if (options.sessionFails) {
        throw new Error('UNKNOWN_SESSION')
      }

      return {
        data: {
          attemptId: '20',
          status: 'awaiting_payment',
          paymentPage:
            'https://sandboxipgpayment.payable.lk/ipg/sandbox/payment?uid=test'
        }
      }
    },

    async get(path, config) {
      calls.push({ method: 'GET', path, config })

      if (options.statusFails) {
        throw {
          response: { status: 404 }
        }
      }

      return { data: { ...status } }
    }
  }

  function makeFlow(session = storage) {
    return createPaymentFlow({
      api,
      storage: session,
      recoveryStorage,
      enabled: options.enabled ?? true,
      navigate(url) {
        redirects.push(url)
      }
    })
  }

  return {
    flow: makeFlow(),
    makeFlow,
    storage,
    recoveryStorage,
    calls,
    redirects,
    status
  }
}

test('guest recovery is issued before payment dispatch', async () => {
  const f = fixture()

  await f.flow.start('10', guest)

  assert.deepEqual(
    f.calls.map(call => call.path),
    [
      '/gateway/guest/orders/10/recovery',
      '/gateway/guest/orders/10/session'
    ]
  )

  assert.equal(f.redirects.length, 1)
})

test('persistent storage contains only read-only credential', async () => {
  const f = fixture()

  await f.flow.start('10', guest)

  const raw = f.recoveryStorage.getItem(recoveryKey)

  assert.deepEqual(JSON.parse(raw), {
    orderId: '10',
    principal: recovery
  })

  assert.equal(raw.includes(guest.token), false)
  assert.equal(f.storage.getItem(sessionKey), null)
})

test('browser reopening restores read-only status access', async () => {
  const f = fixture()

  await f.flow.start('10', guest)

  const reopened = f.makeFlow(memoryStorage())

  const result = await reopened.refresh()

  assert.equal(result.state, 'awaiting_payment')

  assert.deepEqual(f.calls.at(-1), {
    method: 'GET',
    path: '/gateway/recovery/orders/10/status',
    config: {
      headers: {
        'X-Gateway-Recovery-Token': recovery.token
      }
    }
  })
})

test('persistent recovery blocks another session for the same order', async () => {
  const f = fixture()

  await f.flow.start('10', guest)

  const reopened = f.makeFlow(memoryStorage())

  await assert.rejects(
    reopened.start('10', guest),
    /PAYMENT_REVIEW_REQUIRED/
  )

  assert.equal(f.calls.length, 2)
})

test('failed credential issuance prevents payment dispatch', async () => {
  const f = fixture({ issueFails: true })

  await assert.rejects(
    f.flow.start('10', guest),
    /ISSUE_FAILED/
  )

  assert.equal(f.calls.length, 1)
  assert.equal(f.redirects.length, 0)
  assert.equal(f.flow.hasPendingPayment(), true)
})

test('persistent storage failure prevents payment dispatch', async () => {
  const f = fixture()

  f.recoveryStorage.setItem = () => {
    throw new Error('STORAGE_FAILED')
  }

  await assert.rejects(
    f.flow.start('10', guest),
    /STORAGE_FAILED/
  )

  assert.equal(f.calls.length, 1)
  assert.equal(f.redirects.length, 0)
})

test('silent persistent storage failure prevents dispatch', async () => {
  const f = fixture()

  f.recoveryStorage.setItem = () => {}

  await assert.rejects(
    f.flow.start('10', guest),
    /PAYMENT_REVIEW_REQUIRED/
  )

  assert.equal(f.calls.length, 1)
})

test('unknown payment outcome retains recovery credential', async () => {
  const f = fixture({ sessionFails: true })

  await assert.rejects(
    f.flow.start('10', guest),
    /UNKNOWN_SESSION/
  )

  assert.ok(
    f.recoveryStorage.getItem(recoveryKey)
  )

  assert.equal(f.redirects.length, 0)
})

test('verified payment acknowledgement clears recovery context', async () => {
  const f = fixture()

  await f.flow.start('10', guest)

  Object.assign(f.status, {
    paymentStatus: 'paid',
    orderPaymentStatus: 'paid',
    gatewayStatus: 'confirmed'
  })

  const reopened = f.makeFlow(memoryStorage())

  const result = await reopened.acknowledgeCompleted()

  assert.deepEqual(result, {
    cleared: true,
    state: 'confirmed'
  })

  assert.equal(
    f.recoveryStorage.getItem(recoveryKey),
    null
  )
})

test('unconfirmed payment retains persistent context', async () => {
  const f = fixture()

  await f.flow.start('10', guest)

  const result = await f.flow.acknowledgeCompleted()

  assert.equal(result.cleared, false)

  assert.ok(
    f.recoveryStorage.getItem(recoveryKey)
  )
})

test('expired recovery authorization retains context', async () => {
  const f = fixture({ statusFails: true })

  await f.flow.start('10', guest)

  const result = await f.flow.refresh()

  assert.equal(
    result.state,
    'authorization_required'
  )

  assert.ok(
    f.recoveryStorage.getItem(recoveryKey)
  )
})

test('registered customer does not receive guest recovery token', async () => {
  const f = fixture()

  await f.flow.start('10', {
    type: 'customer'
  })

  assert.equal(f.calls.length, 1)

  assert.equal(
    f.recoveryStorage.getItem(recoveryKey),
    null
  )

  assert.ok(f.storage.getItem(sessionKey))
})

test('corrupt persistent context blocks dispatch', async () => {
  const f = fixture()

  f.recoveryStorage.setItem(
    recoveryKey,
    'invalid-json'
  )

  assert.equal(
    (await f.flow.refresh()).state,
    'under_review'
  )

  await assert.rejects(
    f.flow.start('10', guest),
    /PAYMENT_REVIEW_REQUIRED/
  )

  assert.equal(f.calls.length, 0)
})

test('disabled flow performs no recovery requests', async () => {
  const f = fixture({ enabled: false })

  await assert.rejects(
    f.flow.start('10', guest),
    /GATEWAY_UNAVAILABLE/
  )

  assert.equal(f.calls.length, 0)
  assert.equal(f.redirects.length, 0)
})
