import {
  createGatewayPaymentApi,
  GATEWAY_CUSTOMER_ENABLED,
  paymentDisplayState
} from './gatewayPayment.js'

export function createPaymentFlow({
  api,
  storage,
  navigate,
  enabled = GATEWAY_CUSTOMER_ENABLED
}) {
  const gateway = createGatewayPaymentApi(api, { enabled })
  const key = 'southWestPendingGatewayPayment'
  let starting = false

  function readContext() {
    try {
      const data = JSON.parse(storage.getItem(key) || 'null')

      if (
        !data ||
        !/^[1-9][0-9]{0,19}$/.test(data.orderId)
      ) return null

      if (data.principal?.type === 'customer') {
        return data
      }

      if (
        data.principal?.type === 'guest' &&
        /^[a-f0-9]{64}$/i.test(data.principal.token || '')
      ) return data

      return null
    } catch {
      return null
    }
  }

  function hasPendingPayment() {
    // Corrupt context also requires reconciliation.
    return storage.getItem(key) !== null
  }

  async function start(orderId, principal) {
    if (!enabled) throw new Error('GATEWAY_UNAVAILABLE')

    if (starting || hasPendingPayment()) {
      throw new Error('PAYMENT_REVIEW_REQUIRED')
    }

    starting = true

    try {
      const id = String(orderId)

      if (!/^[1-9][0-9]{0,19}$/.test(id)) {
        throw new Error('INVALID_ORDER')
      }

      if (
        typeof orderId === 'number' &&
        !Number.isSafeInteger(orderId)
      ) {
        throw new Error('INVALID_ORDER')
      }

      let identity

      if (principal?.type === 'customer') {
        identity = { type: 'customer' }
      } else if (
        principal?.type === 'guest' &&
        typeof principal.token === 'string' &&
        /^[a-f0-9]{64}$/i.test(principal.token)
      ) {
        identity = {
          type: 'guest',
          token: principal.token
        }
      } else {
        throw new Error('AUTH_REQUIRED')
      }

      // Save before dispatch. Unknown outcomes must not
      // silently create another payment session.
      storage.setItem(key, JSON.stringify({
        orderId: id,
        principal: identity
      }))

      const result = await gateway.createSession(id, identity)

      navigate(result.paymentPage)
    } finally {
      starting = false
    }
  }

  async function refresh() {
    if (!enabled) {
      return { state: 'unavailable' }
    }

    const context = readContext()

    if (!context) {
      return { state: 'context_missing' }
    }

    try {
      const status = await gateway.getStatus(
        context.orderId,
        context.principal
      )

      return {
        state: paymentDisplayState(status),
        orderId: context.orderId
      }
    } catch {
      return { state: 'under_review' }
    }
  }

  return Object.freeze({ start, refresh, hasPendingPayment })
}
