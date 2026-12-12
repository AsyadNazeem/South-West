// Dependency-injected API boundary.
// No automatic session retry or browser-side settlement.

// Only a local Vite test server with a same-origin mock API may offer cards.
export function localGatewayEnabled(env, hostname) {
  return env?.DEV === true && env.MODE === 'gateway-test' &&
    env.VITE_PAYABLE_SANDBOX === 'true' && env.VITE_API_URL === '/api' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
}

export function stagingGatewayEnabled(env, origin) {
  return env?.MODE === 'staging' && env.PROD === true &&
    env.VITE_STAGING_SDK === 'true' && env.VITE_API_URL === 'https://api-staging.southwest.lk/api' &&
    origin === 'https://staging.southwest.lk'
}

export async function readCardAvailability(api) {
  try {
    const response = await api.get('/gateway/availability')
    return response.data?.card === true
  } catch { return false }
}

export const STAGING_GATEWAY = stagingGatewayEnabled(import.meta.env, globalThis.location?.origin)
export const GATEWAY_CUSTOMER_ENABLED = STAGING_GATEWAY || localGatewayEnabled(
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

export function validateHostedPaymentUrl(value) {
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
    url.hostname !== HOST ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/ipg\/sandbox\/?$/.test(url.pathname) ||
    !/^[A-Za-z0-9_.:-]{1,150}$/.test(url.searchParams.get('uid') ?? '') ||
    [...url.searchParams].length !== 1
  ) {
    throw gatewayError('INVALID_PAYMENT_URL')
  }

  return url.href
}

export function createGatewayPaymentApi(
  api,
  { enabled = GATEWAY_CUSTOMER_ENABLED } = {}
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

  async function createSession(orderId, principal) {
    if (principal?.type === 'recovery') {
      throw gatewayError('RECOVERY_READ_ONLY')
    }

    const { path, config } =
      requestDetails(orderId, principal)

    // Do not retry this POST after an uncertain result.
    const response = await api.post(
      `${path}/session`,
      {},
      config
    )

    const data = response?.data

    if (data?.status !== 'awaiting_payment') {
      throw gatewayError('PAYMENT_REVIEW_REQUIRED')
    }

    return {
      status: data.status,
      paymentPage: validateHostedPaymentUrl(
        data.paymentPage
      )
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

    return {
      orderId: String(data.orderId),
      orderStatus: data.orderStatus,
      paymentStatus: data.paymentStatus,
      orderPaymentStatus: data.orderPaymentStatus,
      gatewayStatus: data.gatewayStatus
    }
  }

  return Object.freeze({
    createSession,
    getStatus,
    issueRecovery
  })
}

export function paymentDisplayState(status) {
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
    status?.gatewayStatus === 'awaiting_payment'
  ) {
    return 'awaiting_payment'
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
