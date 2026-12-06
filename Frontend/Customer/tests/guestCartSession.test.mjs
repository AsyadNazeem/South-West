import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addGuestCartItem
} from '../src/utils/guestCartSession.js'

const oldToken = 'a'.repeat(64)
const newToken = 'b'.repeat(64)

const payload = {
  item_id: 61,
  variant_id: 63,
  quantity: 1
}

function makeStorage(initial = null) {
  let token = initial

  return {
    getItem: () => token,
    setItem: (key, value) => { token = value },
    removeItem: () => { token = null }
  }
}

function invalidSession() {
  return {
    response: {
      status: 401,
      data: {
        message: 'Guest checkout session is invalid or expired.'
      }
    }
  }
}

test('valid guest session is reused', async () => {
  const calls = []
  const storage = makeStorage(oldToken)

  const api = {
    post: async (...args) => {
      calls.push(args)
      return { data: { success: true } }
    }
  }

  await addGuestCartItem(api, payload, storage)

  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '/guest-checkout/session/items')
  assert.deepEqual(calls[0][1], payload)
  assert.equal(
    calls[0][2].headers['x-guest-checkout-token'],
    oldToken
  )
  assert.equal(storage.getItem(), oldToken)
})

test('missing token creates one guest session', async () => {
  const storage = makeStorage()
  const calls = []

  const api = {
    post: async (...args) => {
      calls.push(args)
      return { data: { token: newToken } }
    }
  }

  await addGuestCartItem(api, payload, storage)

  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '/guest-checkout/session')
  assert.deepEqual(calls[0][1], payload)
  assert.equal(storage.getItem(), newToken)
})

test('expired guest session is recovered exactly once', async () => {
  const storage = makeStorage(oldToken)
  const calls = []

  const api = {
    post: async (...args) => {
      calls.push(args)

      if (calls.length === 1) throw invalidSession()

      return { data: { token: newToken } }
    }
  }

  await addGuestCartItem(api, payload, storage)

  assert.equal(calls.length, 2)
  assert.equal(calls[0][0], '/guest-checkout/session/items')
  assert.equal(calls[1][0], '/guest-checkout/session')
  assert.deepEqual(calls[1][1], payload)
  assert.equal(storage.getItem(), newToken)
})

test('malformed token is replaced without sending it', async () => {
  const storage = makeStorage('malformed')

  const api = {
    post: async (path) => {
      assert.equal(path, '/guest-checkout/session')
      return { data: { token: newToken } }
    }
  }

  await addGuestCartItem(api, payload, storage)

  assert.equal(storage.getItem(), newToken)
})

for (const status of [400, 403, 409, 429, 500]) {
  test(`HTTP ${status} does not create a replacement session`, async () => {
    const storage = makeStorage(oldToken)
    let calls = 0

    const api = {
      post: async () => {
        calls++
        throw { response: { status } }
      }
    }

    await assert.rejects(
      addGuestCartItem(api, payload, storage)
    )

    assert.equal(calls, 1)
    assert.equal(storage.getItem(), oldToken)
  })
}

test('network failure is not retried', async () => {
  const storage = makeStorage(oldToken)
  let calls = 0

  const api = {
    post: async () => {
      calls++
      throw new Error('Network error')
    }
  }

  await assert.rejects(
    addGuestCartItem(api, payload, storage)
  )

  assert.equal(calls, 1)
  assert.equal(storage.getItem(), oldToken)
})

test('unrelated HTTP 401 does not replace session', async () => {
  const storage = makeStorage(oldToken)
  let calls = 0

  const api = {
    post: async () => {
      calls++
      throw {
        response: {
          status: 401,
          data: { message: 'Unauthorized' }
        }
      }
    }
  }

  await assert.rejects(
    addGuestCartItem(api, payload, storage)
  )

  assert.equal(calls, 1)
  assert.equal(storage.getItem(), oldToken)
})

test('invalid replacement token fails safely', async () => {
  const storage = makeStorage()

  const api = {
    post: async () => ({
      data: { token: 'invalid' }
    })
  }

  await assert.rejects(
    addGuestCartItem(api, payload, storage)
  )

  assert.equal(storage.getItem(), null)
})

test('failed replacement session is not retried', async () => {
  const storage = makeStorage(oldToken)
  let calls = 0

  const api = {
    post: async () => {
      calls++
      throw invalidSession()
    }
  }

  await assert.rejects(
    addGuestCartItem(api, payload, storage)
  )

  assert.equal(calls, 2)
  assert.equal(storage.getItem(), null)
})

test('concurrently changed token is preserved', async () => {
  const storage = makeStorage(oldToken)
  let calls = 0

  const api = {
    post: async () => {
      calls++
      storage.setItem('guestCheckoutToken', newToken)
      throw invalidSession()
    }
  }

  await assert.rejects(
    addGuestCartItem(api, payload, storage)
  )

  assert.equal(calls, 1)
  assert.equal(storage.getItem(), newToken)
})
