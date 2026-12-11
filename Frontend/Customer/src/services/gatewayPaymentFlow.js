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
      storage.getItem(key) === null && recoveryStorage &&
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

  function readContext(snapshot = readSnapshot()) {
    try {
      const data = JSON.parse(snapshot || 'null')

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

  function canStartCheckout() {
    return [[storage, key], [recoveryStorage, recoveryKey]].every(([target, name]) => {
      const snapshot = target?.getItem(name) ?? null
      return snapshot === null || readContext(snapshot) !== null
    })
  }

  function preserveContext(target, name, orderId) {
    if (!target) return
    const snapshot = target.getItem(name)
    if (target.getItem(`${name}:${orderId}`) !== null) {
      throw new Error('PAYMENT_REVIEW_REQUIRED')
    }
    if (snapshot === null) return
    const context = readContext(snapshot)
    if (!context || context.orderId === orderId) {
      throw new Error('PAYMENT_REVIEW_REQUIRED')
    }
    const archiveKey = `${name}:${context.orderId}`
    target.setItem(archiveKey, snapshot)
    if (target.getItem(archiveKey) !== snapshot) throw new Error('PAYMENT_REVIEW_REQUIRED')
  }

  function canResumeUnstarted() {
    return readContext()?.principal?.type === 'customer'
  }

  async function start(orderId, principal, onContextSaved) {
    if (!enabled) throw new Error('GATEWAY_UNAVAILABLE')

    if (starting) {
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

      preserveContext(storage, key, id)
      preserveContext(recoveryStorage, recoveryKey, id)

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

        preserveContext(recoveryStorage, recoveryKey, id)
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

  async function checkCustomerOrder(orderId) {
    if (!enabled) return { state: 'unavailable' }

    try {
      const guestContext = [
        recoveryStorage?.getItem(recoveryKey),
        recoveryStorage?.getItem(`${recoveryKey}:${orderId}`),
        storage.getItem(key),
        storage.getItem(`${key}:${orderId}`)
      ].map(snapshot => readContext(snapshot ?? null)).find(context =>
        context?.orderId === orderId && ['guest', 'recovery'].includes(context.principal.type)
      )
      const status = await gateway.getStatus(
        orderId,
        guestContext?.principal ?? { type: 'customer' }
      )

      return {
        state: paymentDisplayState(status),
        orderId: status.orderId
      }
    } catch (error) {
      if (error?.response?.status === 503) return { state: 'unavailable' }
      if ([401, 403, 404].includes(error?.response?.status)) {
        return { state: 'authorization_required' }
      }

      return { state: 'under_review' }
    }
  }

  async function resumeUnstarted() {
    if (!enabled) throw new Error('GATEWAY_UNAVAILABLE')
    if (starting) throw new Error('PAYMENT_REVIEW_REQUIRED')

    const { target, contextKey } = activeStorage()
    const snapshot = target.getItem(contextKey)
    const context = readContext()

    // Recovery credentials remain read-only. Only the original authenticated
    // customer context may resume an order with no server-side attempt.
    if (!snapshot || !context || context.principal.type !== 'customer') {
      throw new Error('PAYMENT_REVIEW_REQUIRED')
    }

    starting = true

    try {
      const status = await gateway.getStatus(
        context.orderId,
        context.principal
      )

      if (
        status.orderStatus !== 'pending' ||
        status.paymentStatus !== 'pending' ||
        status.orderPaymentStatus !== 'unpaid' ||
        status.gatewayStatus !== 'not_started'
      ) {
        return { state: paymentDisplayState(status), started: false }
      }

      const current = activeStorage()
      if (
        current.target !== target ||
        current.contextKey !== contextKey ||
        target.getItem(contextKey) !== snapshot
      ) {
        throw new Error('PAYMENT_REVIEW_REQUIRED')
      }

      // The customer-authenticated endpoint rechecks ownership and locks the
      // order. It also refuses dispatch if any attempt now exists.
      const result = await gateway.createSession(
        context.orderId,
        context.principal
      )

      navigate(result.paymentPage)
      return { state: 'awaiting_payment', started: true }
    } finally {
      starting = false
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
    checkCustomerOrder,
    canResumeUnstarted,
    resumeUnstarted,
    hasPendingPayment,
    canStartCheckout,
    acknowledgeCompleted
  })
}
