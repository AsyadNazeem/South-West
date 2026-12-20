// Dependency-injected API boundary.
// No automatic session retry or browser-side settlement.

// Only a local Vite test server with a same-origin mock API may offer cards.
export function localGatewayEnabled(env, hostname) {
  return env?.DEV === true && env.MODE === 'gateway-test' &&
    env.VITE_PAYABLE_SANDBOX === 'true' && env.VITE_API_URL === '/api' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
}

export function localSandboxGatewayEnabled(env, origin) {
  if (env?.DEV !== true || env.MODE !== 'development' ||
      env.VITE_PAYABLE_SANDBOX !== 'true') return false
  try {
    const loopback = ['127.0.0.1', 'localhost', '[::1]']
    const page = new URL(origin)
    const api = new URL(env.VITE_API_URL, page)
    return page.protocol === 'http:' && api.protocol === 'http:' &&
      loopback.includes(page.hostname) && loopback.includes(api.hostname) &&
      api.pathname === '/api' && !api.username && !api.password && !api.search && !api.hash
  } catch {
    return false
  }
}

export function stagingGatewayEnabled(env, origin) {
  return env?.MODE === 'staging' && env.PROD === true &&
    env.VITE_STAGING_SDK === 'true' && env.VITE_API_URL === 'https://api-staging.southwest.lk/api' &&
    origin === 'https://staging.southwest.lk'
}

export function productionGatewayEnabled(env, origin) {
  return env?.MODE === 'production' && env.PROD === true &&
    env.VITE_PAYABLE_LIVE === 'true' &&
    env.VITE_API_URL === 'https://api.southwest.lk/api' &&
    origin === 'https://southwest.lk'
}

export async function readCardAvailability(api) {
  try {
    const response = await api.get('/gateway/availability')
    return response.data?.card === true
  } catch { return false }
}

export const STAGING_GATEWAY = stagingGatewayEnabled(import.meta.env, globalThis.location?.origin)
export const LOCAL_SANDBOX_GATEWAY = localSandboxGatewayEnabled(import.meta.env, globalThis.location?.origin)
export const PRODUCTION_GATEWAY =
  import.meta.env?.MODE === 'production' &&
  productionGatewayEnabled(
    import.meta.env, globalThis.location?.origin
  )

export const GATEWAY_CUSTOMER_ENABLED = PRODUCTION_GATEWAY || STAGING_GATEWAY || LOCAL_SANDBOX_GATEWAY || localGatewayEnabled(
  import.meta.env, globalThis.location?.hostname
)

const HOST = 'sandboxipgpayment.payable.lk'

function gatewayError(code) {
  return Object.assign(new Error(code), { code })
}

function validateOrderId(value) {
  if (
    typeof value === 'number' &&
    !Number.isSafeInteger(value)
  ) {
    throw gatewayError('INVALID_ORDER')
  }

  const id = String(value ?? '')

  if (!/^[1-9][0-9]{0,19}$/.test(id)) {
    throw gatewayError('INVALID_ORDER')
  }

  return id
}

export function validateHostedPaymentUrl(value, environment = 'sandbox') {
  if (!['sandbox', 'live'].includes(environment)) {
    throw gatewayError('INVALID_PAYMENT_URL')
  }
  const host = environment === 'live'
    ? 'ipgpayment.payable.lk' : HOST
  const path = environment === 'live'
    ? '/ipg/pro' : '/ipg/sandbox'
  if (typeof value !== 'string') {
    throw gatewayError('INVALID_PAYMENT_URL')
  }

  let url

  try {
    url = new URL(value)
  } catch {
    throw gatewayError('INVALID_PAYMENT_URL')
  }

  if (
    url.protocol !== 'https:' ||
    url.hostname !== host ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    (url.pathname !== path && url.pathname !== path + '/') ||
    !/^[A-Za-z0-9_.:-]{1,150}$/.test(url.searchParams.get('uid') ?? '') ||
    [...url.searchParams].length !== 1
  ) {
    throw gatewayError('INVALID_PAYMENT_URL')
  }

  return url.href
}

export function createGatewayPaymentApi(
  api,
  { enabled = GATEWAY_CUSTOMER_ENABLED, onVerifiedReceipt } = {}
) {
  function requestDetails(orderId, principal) {
    if (enabled !== true) {
      throw gatewayError('GATEWAY_UNAVAILABLE')
    }

    const id = validateOrderId(orderId)

    if (principal?.type === 'recovery') {
      if (
        typeof principal.token !== 'string' ||
        !/^[a-f0-9]{64}$/.test(principal.token)
      ) {
        throw gatewayError('RECOVERY_AUTH_REQUIRED')
      }

      return {
        path: `/gateway/recovery/orders/${id}`,
        config: {
          headers: {
            'X-Gateway-Recovery-Token': principal.token
          }
        }
      }
    }

    if (principal?.type === 'customer') {
      return {
        path: `/gateway/customer/orders/${id}`,
        config: {}
      }
    }

    if (
      principal?.type !== 'guest' ||
      typeof principal.token !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(principal.token)
    ) {
      throw gatewayError('GUEST_AUTH_REQUIRED')
    }

    return {
      path: `/gateway/guest/orders/${id}`,
      config: {
        headers: {
          'X-Guest-Checkout-Token': principal.token
        }
      }
    }
  }

  async function issueRecovery(orderId, principal) {
    if (principal?.type !== 'guest') {
      throw gatewayError('GUEST_AUTH_REQUIRED')
    }

    const { path, config } =
      requestDetails(orderId, principal)

    const response = await api.post(
      `${path}/recovery`,
      {},
      config
    )

    const data = response?.data

    if (
      !data ||
      String(data.orderId) !== validateOrderId(orderId) ||
      typeof data.recoveryToken !== 'string' ||
      !/^[a-f0-9]{64}$/.test(data.recoveryToken) ||
      typeof data.expiresAt !== 'string' ||
      !Number.isFinite(Date.parse(data.expiresAt)) ||
      Date.parse(data.expiresAt) <= Date.now()
    ) {
      throw gatewayError('INVALID_RECOVERY_RESPONSE')
    }

    return Object.freeze({
      type: 'recovery',
      token: data.recoveryToken
    })
  }

  async function createSession(orderId, principal, replacementAttemptId) {
    if (principal?.type === 'recovery') {
      throw gatewayError('RECOVERY_READ_ONLY')
    }

    const { path, config } =
      requestDetails(orderId, principal)

    // Do not retry this POST after an uncertain result.
    const response = await api.post(
      `${path}/session`,
      replacementAttemptId === undefined ? {} : { replacementAttemptId: validateOrderId(replacementAttemptId) },
      config
    )

    const data = response?.data

    if (data?.status !== 'awaiting_payment') {
      throw gatewayError('PAYMENT_REVIEW_REQUIRED')
    }

    return {
      status: data.status,
      ...(principal.type === 'guest' && data.retainGuestCheckoutContext === true
        ? { retainGuestCheckoutContext: true } : {}),
      paymentPage: validateHostedPaymentUrl(
        data.paymentPage,
        PRODUCTION_GATEWAY ? 'live' : 'sandbox'
      )
    }
  }

  async function resumeSession(orderId, principal) {
    if (!PRODUCTION_GATEWAY || principal?.type !== 'customer') {
      throw gatewayError('PAYMENT_REVIEW_REQUIRED')
    }
    const { path, config } = requestDetails(orderId, principal)
    const response = await api.post(`${path}/resume`, {}, config)
    if (response?.data?.status !== 'awaiting_payment') {
      throw gatewayError('PAYMENT_REVIEW_REQUIRED')
    }
    return {
      status: 'awaiting_payment',
      paymentPage: validateHostedPaymentUrl(response.data.paymentPage, 'live')
    }
  }

  async function verifyPayment(orderId, principal) {
    if (!PRODUCTION_GATEWAY ||
        !['customer', 'guest'].includes(principal?.type)) {
      return null
    }

    const { path, config } = requestDetails(
      orderId, principal
    )

    const response = await api.post(
      `${path}/verify`, {}, config
    )

    return {
      checked: response?.data?.checked === true,
      settled: response?.data?.settled === true
    }
  }

  async function getStatus(orderId, principal) {
    const { path, config } =
      requestDetails(orderId, principal)

    const response = await api.get(
      `${path}/status`,
      config
    )

    const data = response?.data

    if (
      !data ||
      String(data.orderId) !== validateOrderId(orderId)
    ) {
      throw gatewayError('INVALID_PAYMENT_STATUS')
    }

    const status = {
      orderId: String(data.orderId),
      orderStatus: data.orderStatus,
      paymentStatus: data.paymentStatus,
      orderPaymentStatus: data.orderPaymentStatus,
      gatewayStatus: data.gatewayStatus
    }
    const receipt = data.receipt
    const continuation = data.continuation
    if (continuation && typeof continuation.reason === 'string' &&
        (['dispatch_first', 'none'].includes(continuation.action) ||
            (PRODUCTION_GATEWAY && principal.type === 'customer' &&
                continuation.action === 'resume_existing' &&
                continuation.reason === 'EXISTING_SESSION_AVAILABLE') ||
            (continuation.action === 'dispatch_replacement' && continuation.reason === 'REPLACEMENT_AVAILABLE' &&
                typeof continuation.attemptId === 'string' && /^[1-9][0-9]{0,19}$/.test(continuation.attemptId)))) {
      status.continuation = continuation
    }
    if (data.checkoutActivity === 'inactive' && status.paymentStatus === 'pending' &&
        status.orderPaymentStatus === 'unpaid') status.checkoutActivity = 'inactive'
    if (data.reconciliationRequired === true) status.reconciliationRequired = true
    if (paymentDisplayState(status) === 'confirmed' &&
        typeof receipt?.orderReference === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(receipt.orderReference) &&
        typeof receipt.amount === 'string' && /^\d{1,13}\.\d{2}$/.test(receipt.amount) &&
        Number(receipt.amount) > 0 && receipt.currency === 'LKR') {
      status.receipt = {
        orderReference: receipt.orderReference,
        amount: receipt.amount,
        currency: receipt.currency,
        canViewOrder: principal.type === 'customer' && receipt.canViewOrder === true
      }
      try { onVerifiedReceipt?.(status) } catch { /* Measurement is independent of payment verification. */ }
    }
    return status
  }

  return Object.freeze({
    createSession,
    resumeSession,
    getStatus,
    verifyPayment,
    issueRecovery
  })
}

export function paymentDisplayState(status) {
  if (status?.gatewayStatus === 'terminal_failure' &&
      status?.paymentStatus === 'failed' && status?.orderPaymentStatus === 'unpaid') {
    return 'failed'
  }
  if (status?.gatewayStatus === 'terminal_cancellation' &&
      status?.paymentStatus === 'cancelled' && status?.orderPaymentStatus === 'unpaid') {
    return 'cancelled'
  }

  if (
    status?.paymentStatus === 'paid' &&
    status?.orderPaymentStatus === 'paid' &&
    status?.gatewayStatus === 'confirmed'
  ) {
    return 'confirmed'
  }

  if (
    status?.paymentStatus === 'refunded' &&
    status?.orderPaymentStatus === 'refunded' &&
    status?.gatewayStatus === 'confirmed'
  ) {
    return 'refunded'
  }

  if (
    status?.paymentStatus === 'partially_refunded' &&
    status?.orderPaymentStatus === 'partially_refunded' &&
    status?.gatewayStatus === 'confirmed'
  ) {
    return 'partially_refunded'
  }

  if (
    ['unknown', 'needs_reconciliation',
      'session_requested'].includes(status?.gatewayStatus)
  ) {
    return 'under_review'
  }

  if (
    status?.paymentStatus === 'pending' &&
    status?.orderPaymentStatus === 'unpaid' &&
    ['awaiting_payment', 'pending_verification', 'provider_attempt_failed'].includes(status?.gatewayStatus)
  ) {
    return status.gatewayStatus
  }

  if (
    status?.paymentStatus === 'pending' &&
    status?.orderPaymentStatus === 'unpaid' &&
    status?.gatewayStatus === 'not_started'
  ) {
    return 'not_started'
  }

  // Failed, cancelled or conflicting gateway outcomes
  // require review before another payment is attempted.
  return 'under_review'
}
