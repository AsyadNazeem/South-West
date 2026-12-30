<script setup>
import { trackVerifiedCardPurchase } from '@/services/analytics'
import { computed, ref, onMounted, onUnmounted } from 'vue'
import { PRODUCTION_GATEWAY } from '../services/gatewayPayment.js'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import api from '../services/api.js'
import {
  createPaymentFlow
} from '../services/gatewayPaymentFlow.js'

const state = ref('loading')
const checking = ref(false)
const resumable = ref(false)
const replacement = ref(false)
const existingSession = ref(false)
const continuationReason = ref(null)
const receipt = ref(null)
const orderId = ref(null)
const checkoutInactive = ref(false)
const reconciliationRequired = ref(false)
const route = useRoute()
const router = useRouter()
const cancellationReturn = computed(() =>
  ['cancelled', 'canceled'].includes(String(route.query.status || '').toLowerCase())
)

const completedStates = [
  'confirmed',
  'refunded',
  'partially_refunded'
]

const messages = {
  loading: 'Checking your payment status.',
  failed: 'Payment failed. Contact support before paying again.',
  cancelled: 'The payment session was verified as cancelled. Contact support before paying again.',
  provider_attempt_failed: 'The provider reported an unsuccessful card attempt. The payment session may still be open. Check this page again before trying to pay.',
  authorization_required: 'Your payment authorization has expired or is unavailable. Please sign in again if you have an account, or contact support before making another payment.',
  unavailable: 'Online card payments are currently unavailable.',
  context_missing: 'Your payment session could not be recovered. Please contact support before attempting another payment.',
  confirmed: 'Your payment has been verified.',
  awaiting_payment: 'Your payment has not yet been confirmed.',
  pending_verification: 'Your payment is being verified. Check this page again before attempting another payment.',
  not_started: 'No payment session has been confirmed.',
  under_review: 'Your payment could not be confirmed. Please contact support before making another payment.',
  refunded: 'Your payment has been refunded.',
  partially_refunded: 'Part of your payment has been refunded.'
}
const continuationMessages = {
  EARLIER_ATTEMPT_UNRESOLVED: 'An earlier payment session may still succeed. Check its status before paying again.',
  TERMINAL_RETRY_UNAVAILABLE: 'This session has ended. A replacement payment is currently unavailable. Contact support.',
  ORDER_TERMS_REVIEW_REQUIRED: 'The order and invoice need review before payment can continue. Contact support.',
  RESERVED_STOCK_UNAVAILABLE: 'The stock reserved for this order is unavailable. Contact support before paying.',
  REQUOTE_REQUIRED: 'Checkout terms have changed. Return to the shop and review a new checkout quote before paying.',
  RECOVERY_READ_ONLY: 'This recovery link can check payment status. To continue an unstarted payment, use the original guest checkout session.',
  EXISTING_SESSION_AVAILABLE: 'You can return to the existing secure payment page without creating another order.'
}

let refreshTimer = null
let disposed = false
let lastVerificationAt = 0
let autoPollUntil = 0

function scheduleRefresh() {
  if (
    disposed ||
    !PRODUCTION_GATEWAY ||
    Date.now() >= autoPollUntil ||
    !orderId.value ||
    reconciliationRequired.value ||
    ![
      'awaiting_payment',
      'pending_verification',
      'provider_attempt_failed',
      'under_review'
    ].includes(state.value)
  ) return

  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void refresh()
  }, 10000)
}

async function refresh() {
  if (checking.value || disposed) return

  clearTimeout(refreshTimer)
  refreshTimer = null

  checking.value = true

  try {
    const flow = createPaymentFlow({
      api,
      onVerifiedReceipt: trackVerifiedCardPurchase,
      storage: window.sessionStorage,
      recoveryStorage: window.localStorage,
      navigate: url => window.location.assign(url)
    })

    const requestedOrderId = typeof route.query.orderId === 'string'
      ? route.query.orderId
      : null
    const verify = PRODUCTION_GATEWAY &&
      Date.now() - lastVerificationAt >= 35000

    if (verify) lastVerificationAt = Date.now()

    const result = requestedOrderId
      ? await flow.checkCustomerOrder(requestedOrderId, { verify })
      : await flow.refresh({ verify })

    if (disposed) return
    state.value = result.state
    receipt.value = result.receipt ?? null
    orderId.value = result.orderId ?? null
    checkoutInactive.value = result.checkoutActivity === 'inactive'
    reconciliationRequired.value = result.reconciliationRequired === true
    continuationReason.value = result.continuation?.reason ?? null
    replacement.value = result.continuation?.action === 'dispatch_replacement'
    existingSession.value = result.continuation?.action === 'resume_existing'
    resumable.value = !reconciliationRequired.value &&
      (existingSession.value || replacement.value || (!cancellationReturn.value && result.continuation?.action === 'dispatch_first'))
  } catch {
    state.value = 'under_review'
    checkoutInactive.value = false
    reconciliationRequired.value = false
    continuationReason.value = null
    replacement.value = false
    existingSession.value = false
    resumable.value = false
  } finally {
    checking.value = false
    scheduleRefresh()
  }
}

async function resumePayment() {
  if (checking.value || !resumable.value) return

  checking.value = true
  resumable.value = false

  try {
    const flow = createPaymentFlow({
      api,
      onVerifiedReceipt: trackVerifiedCardPurchase,
      storage: window.sessionStorage,
      recoveryStorage: window.localStorage,
      navigate: url => window.location.assign(url)
    })

    const requestedOrderId = typeof route.query.orderId === 'string' ? route.query.orderId : null
    const result = await flow.resumeUnstarted(requestedOrderId, {
      existingOnly: existingSession.value,
      customerOnly: existingSession.value
    })
    state.value = result.state
  } catch (error) {
    state.value = 'under_review'
    continuationReason.value = error?.response?.data?.code ?? null
  } finally {
    checking.value = false
  }
}

async function finishPayment() {
  if (checking.value) return
  if (typeof route.query.orderId === 'string') {
    await router.replace('/')
    return
  }

  checking.value = true

  try {
    const flow = createPaymentFlow({
      api,
      onVerifiedReceipt: trackVerifiedCardPurchase,
      storage: window.sessionStorage,
      recoveryStorage: window.localStorage
    })

    const result = await flow.acknowledgeCompleted()

    state.value = result.state

    if (result.cleared) {
      await router.replace('/')
    }
  } catch {
    state.value = 'under_review'
  } finally {
    checking.value = false
  }
}

onMounted(() => {
  autoPollUntil = Date.now() + 180000
  void refresh()
})

onUnmounted(() => {
  disposed = true
  clearTimeout(refreshTimer)
})
</script>

<template>
  <main class="payment-result">
    <section class="payment-card">
      <p class="eyebrow">SOUTH WEST</p>
      <h1>Payment status</h1>

      <p role="status" aria-live="polite">
        {{ replacement && resumable ? 'The previous payment attempt has ended. You can start a replacement for this order.' : messages[state] || messages.under_review }}
      </p>
      <p v-if="checkoutInactive">
        This checkout started a while ago and payment is still unconfirmed. Check the latest status before trying to pay again.
      </p>
      <p v-if="!completedStates.includes(state) && continuationMessages[continuationReason]">
        {{ continuationMessages[continuationReason] }}
      </p>

      <p v-if="state === 'confirmed'">
        Check your order for its fulfilment status.
      </p>
      <p v-if="state === 'confirmed' && reconciliationRequired">
        Later payment activity requires review. Contact support before making another payment.
      </p>
      <p v-if="cancellationReturn && orderId && ['awaiting_payment', 'pending_verification', 'provider_attempt_failed', 'under_review', 'not_started'].includes(state)">
        You returned from checkout with a cancellation message. A browser message alone cannot confirm that the payment session has ended.
      </p>
      <p v-if="state === 'confirmed' && receipt">
        Order <strong>{{ receipt.orderReference }}</strong>
        · {{ receipt.currency }} {{ receipt.amount }} paid
      </p>

      <div class="payment-actions">
        <RouterLink
          v-if="state === 'confirmed' && receipt?.canViewOrder"
          :to="{ path: '/account/orders', query: { orderId } }"
        >
          View order
        </RouterLink>
        <button
          v-if="resumable && (existingSession || replacement || state === 'not_started')"
          type="button"
          :disabled="checking"
          @click="resumePayment"
        >
          {{ checking ? 'Preparing payment...' : existingSession ? 'Continue Payment' : replacement ? 'Start replacement payment' : 'Continue Checkout' }}
        </button>
        <RouterLink v-if="continuationReason === 'REQUOTE_REQUIRED'" to="/shop">
          Review products for a new checkout
        </RouterLink>

        <button
          v-if="!completedStates.includes(state) && state !== 'unavailable'"
          type="button"
          :disabled="checking"
          @click="refresh"
        >
          {{ checking ? 'Checking...' : 'Check payment status' }}
        </button>

        <button
          v-if="completedStates.includes(state)"
          type="button"
          :disabled="checking"
          @click="finishPayment"
        >
          {{ checking ? 'Verifying...' : 'Finish and return to store' }}
        </button>

        <RouterLink v-else to="/">
          Return to store
        </RouterLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.payment-result {
  min-height: 55vh;
  display: grid;
  place-items: center;
  padding: 32px 16px;
}

.payment-card {
  width: 100%;
  max-width: 540px;
  padding: 32px;
  border: 1px solid #e5e7eb;
  border-radius: 16px;
  background: white;
  color: #1f2937;
}

.eyebrow {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 2px;
}

h1 {
  margin: 12px 0 20px;
  font-size: 26px;
}

p {
  line-height: 1.65;
}

.payment-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: center;
  margin-top: 24px;
}

button {
  padding: 12px 18px;
  border: 1px solid #1f2937;
  border-radius: 8px;
  background: #1f2937;
  color: white;
  cursor: pointer;
}

button:disabled {
  opacity: .5;
  cursor: wait;
}
</style>
