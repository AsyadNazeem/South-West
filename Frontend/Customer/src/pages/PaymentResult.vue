<script setup>
import { ref, onMounted } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import api from '../services/api.js'
import {
  createPaymentFlow
} from '../services/gatewayPaymentFlow.js'

const state = ref('loading')
const checking = ref(false)
const resumable = ref(false)
const route = useRoute()
const router = useRouter()

const completedStates = [
  'confirmed',
  'refunded',
  'partially_refunded'
]

const messages = {
  loading: 'Checking your payment status.',
  cancelled: 'Payment was cancelled. Contact support before paying again.',
  failed: 'Payment failed. Contact support before paying again.',
  expired: 'The payment session expired. Contact support before paying again.',
  authorization_required: 'Your payment authorization has expired or is unavailable. Please sign in again if you have an account, or contact support before making another payment.',
  unavailable: 'Online card payments are currently unavailable.',
  context_missing: 'Your payment session could not be recovered. Please contact support before attempting another payment.',
  confirmed: 'Your payment has been verified.',
  awaiting_payment: 'Your payment has not yet been confirmed.',
  not_started: 'No payment session has been confirmed.',
  under_review: 'Your payment could not be confirmed. Please contact support before making another payment.',
  refunded: 'Your payment has been refunded.',
  partially_refunded: 'Part of your payment has been refunded.'
}

async function refresh() {
  if (checking.value) return

  checking.value = true

  try {
    const flow = createPaymentFlow({
      api,
      storage: window.sessionStorage,
      recoveryStorage: window.localStorage,
      navigate: url => window.location.assign(url)
    })

    const requestedOrderId = typeof route.query.orderId === 'string'
      ? route.query.orderId
      : null
    const result = requestedOrderId
      ? await flow.checkCustomerOrder(requestedOrderId)
      : await flow.refresh()
    state.value = result.reason || result.state
    resumable.value = !requestedOrderId && result.state === 'not_started' &&
      flow.canResumeUnstarted()
  } catch {
    state.value = 'under_review'
  } finally {
    checking.value = false
  }
}

async function resumePayment() {
  if (checking.value) return

  checking.value = true
  resumable.value = false

  try {
    const flow = createPaymentFlow({
      api,
      storage: window.sessionStorage,
      recoveryStorage: window.localStorage,
      navigate: url => window.location.assign(url)
    })

    const result = await flow.resumeUnstarted()
    state.value = result.state
  } catch {
    state.value = 'under_review'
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

onMounted(refresh)
</script>

<template>
  <main class="payment-result">
    <section class="payment-card">
      <p class="eyebrow">SOUTH WEST</p>
      <h1>Payment status</h1>

      <p role="status" aria-live="polite">
        {{ messages[state] || messages.under_review }}
      </p>

      <p v-if="state === 'confirmed'">
        Your order will continue through the normal
        fulfillment process.
      </p>

      <div class="payment-actions">
        <button
          v-if="state === 'not_started' && resumable"
          type="button"
          :disabled="checking"
          @click="resumePayment"
        >
          {{ checking ? 'Preparing payment...' : 'Continue to secure payment' }}
        </button>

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
