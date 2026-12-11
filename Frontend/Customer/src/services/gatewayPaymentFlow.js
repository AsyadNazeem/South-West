import {
  createGatewayPaymentApi,
  GATEWAY_CUSTOMER_ENABLED,
  paymentDisplayState
} from './gatewayPayment.js'

export function createPaymentFlow({
  api,
  storage,
  recoveryStorage = null,
  navigate,
  enabled = GATEWAY_CUSTOMER_ENABLED
}) {
  const gateway = createGatewayPaymentApi(api, { enabled })
  const key = 'southWestPendingGatewayPayment'
  const recoveryKey = 'southWestGuestPaymentRecovery'
  let starting = false

  function activeStorage() {
    if (
      recoveryStorage &&
      recoveryStorage.getItem(recoveryKey) !== null
    ) {
      return {
        target: recoveryStorage,
        contextKey: recoveryKey
      }
    }

    return {
      target: storage,
      contextKey: key
    }
  }

  function readSnapshot() {
    const { target, contextKey } = activeStorage()

    return target.getItem(contextKey)
  }

  function readContext() {
    try {
      const data = JSON.parse(readSnapshot() || 'null')

      if (
        !data ||
        typeof data.orderId !== 'string' ||
        !/^[1-9][0-9]{0,19}$/.test(data.orderId)
      ) return null

      if (
        data.principal?.type === 'recovery' &&
        typeof data.principal.token === 'string' &&
        /^[a-f0-9]{64}$/.test(data.principal.token)
      ) return data

      if (data.principal?.type === 'customer') {
        return data
      }

      if (
        data.principal?.type === 'guest' &&
        typeof data.principal.token === 'string' &&
        /^[a-f0-9]{64}$/i.test(data.principal.token || '')
      ) return data

      return null
    } catch {
      return null
    }
  }

  function hasPendingPayment() {
    // Corrupt context also requires reconciliation.
    return (
      storage.getItem(key) !== null ||
      (
        recoveryStorage !== null &&
        recoveryStorage.getItem(recoveryKey) !== null
      )
    )
  }

  async function start(orderId, principal, onContextSaved) {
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
      const snapshot = JSON.stringify({
        orderId: id,
        principal: identity
      })
      storage.setItem(key, snapshot)
      if (storage.getItem(key) !== snapshot) throw new Error('PAYMENT_REVIEW_REQUIRED')

      if (
        identity.type === 'guest' &&
        recoveryStorage
      ) {
        // Obtain a read-only credential before financial dispatch.
        const recoveryIdentity = await gateway.issueRecovery(
          id,
          identity
        )

        const recoveryContext = JSON.stringify({
          orderId: id,
          principal: recoveryIdentity
        })

        recoveryStorage.setItem(
          recoveryKey,
          recoveryContext
        )

        // Fail closed if persistent storage did not retain it.
        if (
          recoveryStorage.getItem(recoveryKey) !==
          recoveryContext
        ) {
          throw new Error('PAYMENT_REVIEW_REQUIRED')
        }

        // The persistent context contains no checkout credential.
        storage.removeItem(key)
      }

      if (onContextSaved) await onContextSaved()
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
      try {
        return {
          state: hasPendingPayment()
            ? 'under_review'
            : 'context_missing'
        }
      } catch {
        return { state: 'under_review' }
      }
    }

    try {
      const status = await gateway.getStatus(
        context.orderId,
        context.principal
      )

      const state = paymentDisplayState(status)
      const result = { state, orderId: context.orderId }
      if (state === 'under_review' && status.orderPaymentStatus === 'unpaid' &&
          ['pending', 'failed', 'cancelled'].includes(status.paymentStatus) &&
          ['failed', 'cancelled', 'expired'].includes(status.gatewayStatus)) {
        result.reason = status.gatewayStatus
      }
      return result
    } catch (error) {
      if (error?.response?.status === 503) return { state: 'unavailable' }
      if ([401, 403, 404].includes(error?.response?.status)) {
        return { state: 'authorization_required' }
      }

      return { state: 'under_review' }
    }
  }

  async function acknowledgeCompleted() {
    if (!enabled || starting) {
      return { cleared: false, state: 'under_review' }
    }

    try {
      const { target, contextKey } = activeStorage()
      const snapshot = target.getItem(contextKey)
      const context = readContext()

      if (!snapshot || !context) {
        return { cleared: false, state: 'under_review' }
      }

      // Never trust a previous UI result or redirect parameter.
      // Retrieve a fresh authorized server status.

      const status = await gateway.getStatus(
        context.orderId,
        context.principal
      )

      const state = paymentDisplayState(status)

      if (![
        'confirmed',
        'refunded',
        'partially_refunded'
      ].includes(state)) {
        return { cleared: false, state }
      }

      // Do not remove a context that changed during verification.

      const current = activeStorage()

      if (
        current.target !== target ||
        current.contextKey !== contextKey ||
        target.getItem(contextKey) !== snapshot
      ) {
        return { cleared: false, state: 'under_review' }
      }

      target.removeItem(contextKey)

      return { cleared: true, state }
    } catch (error) {
      return {
        cleared: false,
        state: [401, 403, 404].includes(error?.response?.status)
          ? 'authorization_required'
          : 'under_review'
      }
    }
  }

  return Object.freeze({
    start,
    refresh,
    hasPendingPayment,
    acknowledgeCompleted
  })
}
