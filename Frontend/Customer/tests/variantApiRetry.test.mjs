import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { isActiveVariant } from '../src/utils/variantUrl.js'

const source = readFileSync(
  new URL('../scripts/generate-sitemap.mjs', import.meta.url),
  'utf8'
)

const start = source.indexOf(
  'async function fetchVariants(product) {'
)

const end = source.indexOf(
  '\nfunction getActualProductImage(',
  start
)

assert.ok(start >= 0, 'fetchVariants function missing')
assert.ok(end > start, 'Function boundary missing')

const implementation = source.slice(start, end)

const product = { id: 98 }

const activeVariant = {
  id: 112,
  is_active: true,
  is_default: true,
  selling_price: 3990,
  available_quantity: 2
}

function success(variants = [activeVariant]) {
  return new Response(
    JSON.stringify({
      success: true,
      data: variants
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json'
      }
    }
  )
}

function httpError(status) {
  return new Response('API error', { status })
}

function timeoutError() {
  return new DOMException(
    'Request timed out',
    'TimeoutError'
  )
}

function harness(actions, strictRefresh = false) {
  const requests = []
  const delays = []
  const warnings = []
  const timeouts = []

  const context = vm.createContext({
    apiBase: 'https://fixture.example/api',
    strictRefresh,
    isActiveVariant,
    TypeError,

    AbortSignal: {
      timeout(ms) {
        timeouts.push(ms)
        return AbortSignal.timeout(ms)
      }
    },

    console: {
      warn(...args) {
        warnings.push(args.join(' '))
      }
    },

    setTimeout(callback, ms) {
      delays.push(ms)
      queueMicrotask(callback)
      return 0
    },

    async fetch(url, options) {
      requests.push({ url, options })

      const index = requests.length - 1

      if (index >= actions.length) {
        throw new Error('Unexpected extra API request')
      }

      const action = actions[index]

      if (action instanceof Error) {
        throw action
      }

      if (typeof action === 'function') {
        return await action()
      }

      return action
    }
  })

  const fetchVariants = vm.runInContext(
    implementation + '\nfetchVariants',
    context
  )

  return {
    run: () => fetchVariants(product),
    requests,
    delays,
    warnings,
    timeouts
  }
}

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

test('successful request does not retry', async () => {
  const h = harness([success()])

  assert.deepEqual(
    plain(await h.run()),
    [activeVariant]
  )

  assert.equal(h.requests.length, 1)
  assert.deepEqual(h.delays, [])
  assert.deepEqual(h.timeouts, [15000])

  assert.equal(
    h.requests[0].url,
    'https://fixture.example/api/store/products/98/variants'
  )
})

test('network failure retries and recovers', async () => {
  const h = harness([
    new TypeError('fetch failed'),
    success()
  ])

  assert.deepEqual(
    plain(await h.run()),
    [activeVariant]
  )

  assert.equal(h.requests.length, 2)
  assert.deepEqual(h.delays, [1000])
})

test('request timeout retries and recovers', async () => {
  const h = harness([
    timeoutError(),
    success()
  ])

  assert.deepEqual(
    plain(await h.run()),
    [activeVariant]
  )

  assert.equal(h.requests.length, 2)
})

for (const status of [429, 500, 503]) {
  test(`HTTP ${status} retries and recovers`, async () => {
    const h = harness([
      httpError(status),
      success()
    ])

    assert.deepEqual(
      plain(await h.run()),
      [activeVariant]
    )

    assert.equal(h.requests.length, 2)
    assert.deepEqual(h.delays, [1000])
  })
}

for (const status of [401, 404]) {
  test(`HTTP ${status} is not retried`, async () => {
    const h = harness([
      httpError(status)
    ])

    assert.equal(await h.run(), null)
    assert.equal(h.requests.length, 1)
    assert.deepEqual(h.delays, [])
  })
}

test('invalid JSON is not retried', async () => {
  const h = harness([
    new Response('not valid JSON', {
      status: 200
    })
  ])

  assert.equal(await h.run(), null)
  assert.equal(h.requests.length, 1)
})

test('unexpected payload is not retried', async () => {
  const h = harness([
    new Response(
      JSON.stringify({
        success: true,
        data: {}
      }),
      { status: 200 }
    )
  ])

  assert.equal(await h.run(), null)
  assert.equal(h.requests.length, 1)
})

test('strict mode throws after three failures', async () => {
  const h = harness([
    timeoutError(),
    timeoutError(),
    timeoutError()
  ], true)

  await assert.rejects(
    h.run(),
    /Request timed out/
  )

  assert.equal(h.requests.length, 3)
  assert.deepEqual(h.delays, [1000, 2000])
})

test('normal mode returns null after three failures', async () => {
  const h = harness([
    httpError(503),
    httpError(503),
    httpError(503)
  ])

  assert.equal(await h.run(), null)
  assert.equal(h.requests.length, 3)
  assert.deepEqual(h.delays, [1000, 2000])

  assert.ok(
    h.warnings.some(message =>
      message.includes(
        'Could not retrieve variants for product 98'
      )
    )
  )
})

test('successful empty variant list is preserved', async () => {
  const h = harness([success([])], true)

  assert.deepEqual(
    plain(await h.run()),
    []
  )

  assert.equal(h.requests.length, 1)
})

test('inactive variants remain filtered', async () => {
  const h = harness([
    success([
      activeVariant,
      {
        id: 113,
        is_active: false,
        selling_price: 999
      }
    ])
  ])

  assert.deepEqual(
    plain(await h.run()),
    [activeVariant]
  )
})

test('retry delays are bounded and exponential', async () => {
  const h = harness([
    httpError(500),
    httpError(503),
    success()
  ])

  assert.deepEqual(
    plain(await h.run()),
    [activeVariant]
  )

  assert.equal(h.requests.length, 3)
  assert.deepEqual(h.delays, [1000, 2000])
  assert.deepEqual(
    h.timeouts,
    [15000, 15000, 15000]
  )
})

test('response body timeout retries and recovers', async () => {
  const h = harness([
    {
      ok: true,
      status: 200,
      async json() {
        throw timeoutError()
      }
    },
    success()
  ])

  assert.deepEqual(
    plain(await h.run()),
    [activeVariant]
  )

  assert.equal(h.requests.length, 2)
  assert.deepEqual(h.delays, [1000])
})

test('strict mode does not retry permanent HTTP errors', async () => {
  const h = harness([
    httpError(404)
  ], true)

  await assert.rejects(
    h.run(),
    /HTTP 404/
  )

  assert.equal(h.requests.length, 1)
  assert.deepEqual(h.delays, [])
})
