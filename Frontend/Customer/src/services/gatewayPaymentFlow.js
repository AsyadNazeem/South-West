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
  onVerifiedReceipt,
  enabled = GATEWAY_CUSTOMER_ENABLED
}) {
  const gateway = createGatewayPaymentApi(api, { enabled, onVerifiedReceipt })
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

  async function saveGuestRecovery(id, identity) {
    if (!recoveryStorage) return
    const existing = readContext(recoveryStorage.getItem(recoveryKey))
    if (existing?.orderId === id && existing.principal.type === 'recovery') return
    const recoveryIdentity = await gateway.issueRecovery(id, identity)
    const snapshot = JSON.stringify({ orderId: id, principal: recoveryIdentity })
    preserveContext(recoveryStorage, recoveryKey, id)
    recoveryStorage.setItem(recoveryKey, snapshot)
    if (recoveryStorage.getItem(recoveryKey) !== snapshot) throw new Error('PAYMENT_REVIEW_REQUIRED')
  }

  async function readAuthorizedStatus(
    id, principal, { verify = false } = {}
  ) {
    try {
      const status = await gateway.getStatus(id, principal)

      if (
        !verify ||
        !['customer', 'guest'].includes(principal?.type) ||
        status.reconciliationRequired === true ||
        status.paymentStatus !== 'pending' ||
        status.orderPaymentStatus !== 'unpaid' ||
        ![
          'awaiting_payment',
          'pending_verification',
          'provider_attempt_failed',
          'unknown'
        ].includes(status.gatewayStatus)
      ) {
        return status
      }

      try {
        const result = await gateway.verifyPayment(id, principal)

        if (result === null) return status

        // Only the trusted status endpoint determines the UI.
        return await gateway.getStatus(id, principal)
      } catch {
        // Keep the last known status if verification fails.
        return status
      }
    } catch (error) {
      if (principal.type !== 'guest' || ![401, 403, 404].includes(error?.response?.status)) throw error
      const context = [recoveryStorage?.getItem(recoveryKey), recoveryStorage?.getItem(`${recoveryKey}:${id}`)]
        .map(snapshot => readContext(snapshot ?? null))
        .find(candidate => candidate?.orderId === id && candidate.principal.type === 'recovery')
      if (!context) throw error
      return gateway.getStatus(id, context.principal)
    }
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
        await saveGuestRecovery(id, identity)
      }

      if (onContextSaved) await onContextSaved()
      const result = await gateway.createSession(id, identity)
      if (identity.type === 'guest' && recoveryStorage && !result.retainGuestCheckoutContext && storage.getItem(key) === snapshot) {
        storage.removeItem(key)
      }

      navigate(result.paymentPage)
    } finally {
      starting = false
    }
  }

  async function refresh({ verify = false } = {}) {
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
      const status = await readAuthorizedStatus(
        context.orderId,
        context.principal,
        { verify }
      )

      const state = paymentDisplayState(status)
      const result = { state, orderId: context.orderId }
      if (status.receipt) result.receipt = status.receipt
      if (status.checkoutActivity) result.checkoutActivity = status.checkoutActivity
      if (status.continuation) result.continuation = status.continuation
      if (status.reconciliationRequired) result.reconciliationRequired = true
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

  async function checkCustomerOrder(
    orderId, { verify = false } = {}
  ) {
    if (!enabled) return { state: 'unavailable' }

    try {
      const guestContext = [
        storage.getItem(key),
        storage.getItem(`${key}:${orderId}`),
        recoveryStorage?.getItem(recoveryKey),
        recoveryStorage?.getItem(`${recoveryKey}:${orderId}`)
      ].map(snapshot => readContext(snapshot ?? null)).find(context =>
        context?.orderId === orderId && ['guest', 'recovery'].includes(context.principal.type)
      )
      const status = await readAuthorizedStatus(
        orderId,
        guestContext?.principal ?? { type: 'customer' },
        { verify }
      )

      return {
        state: paymentDisplayState(status),
        orderId: status.orderId,
        ...(status.receipt ? { receipt: status.receipt } : {}),
        ...(status.checkoutActivity ? { checkoutActivity: status.checkoutActivity } : {}),
        ...(status.reconciliationRequired ? { reconciliationRequired: true } : {}),
        ...(status.continuation ? { continuation: status.continuation } : {})
      }
    } catch (error) {
      if (error?.response?.status === 503) return { state: 'unavailable' }
      if ([401, 403, 404].includes(error?.response?.status)) {
        return { state: 'authorization_required' }
      }

      return { state: 'under_review' }
    }
  }

  function canResumeUnstarted() {
    return ['customer', 'guest'].includes(readContext()?.principal?.type)
  }

  async function resumeUnstarted(requestedOrderId = null, { customerOnly = false, existingOnly = false } = {}) {
    if (!enabled) throw new Error('GATEWAY_UNAVAILABLE')
    if (starting) throw new Error('PAYMENT_REVIEW_REQUIRED')

    const { target, contextKey } = activeStorage()
    const snapshot = target.getItem(contextKey)
    const saved = readContext()
    const archived = requestedOrderId && storage.getItem(`${key}:${requestedOrderId}`)
    const matchingGuest = [saved, archived && readContext(archived)].find(context =>
      context?.principal.type === 'guest' && context.orderId === requestedOrderId)
    const context = requestedOrderId
      ? (!customerOnly && matchingGuest) || { orderId: requestedOrderId, principal: { type: 'customer' } }
      : saved

    if (!context || context.principal.type === 'recovery') {
      throw new Error('PAYMENT_REVIEW_REQUIRED')
    }

    starting = true

    try {
      const status = await gateway.getStatus(
        context.orderId,
        context.principal
      )

      if (
        status.reconciliationRequired ||
        !(existingOnly ? ['resume_existing'] : ['dispatch_first', 'dispatch_replacement', 'resume_existing'])
          .includes(status.continuation?.action) ||
        (status.continuation?.action === 'resume_existing' && context.principal.type !== 'customer')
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

      if (context.principal.type === 'guest') {
        await saveGuestRecovery(context.orderId, context.principal)
      }
      if (requestedOrderId) {
        const currentCheckout = storage.getItem(key)
        const previous = readContext(currentCheckout)
        if (currentCheckout && !previous) throw new Error('PAYMENT_REVIEW_REQUIRED')
        if (previous && previous.orderId !== context.orderId) {
          const archive = `${key}:${previous.orderId}`
          storage.setItem(archive, currentCheckout)
          if (storage.getItem(archive) !== currentCheckout) throw new Error('PAYMENT_REVIEW_REQUIRED')
        }
        const continued = JSON.stringify(context)
        storage.setItem(key, continued)
        if (storage.getItem(key) !== continued) throw new Error('PAYMENT_REVIEW_REQUIRED')
      }
      const result = status.continuation.action === 'resume_existing'
        ? await gateway.resumeSession(context.orderId, context.principal)
        : await gateway.createSession(
            context.orderId,
            context.principal,
            status.continuation.action === 'dispatch_replacement' ? status.continuation.attemptId : undefined
          )
      if (context.principal.type === 'guest' && recoveryStorage &&
          !result.retainGuestCheckoutContext && readContext(storage.getItem(key))?.orderId === context.orderId) storage.removeItem(key)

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
