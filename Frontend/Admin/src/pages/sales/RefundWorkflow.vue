<script setup>
import { computed, ref, watch } from 'vue'
import api from '@/api/axios'
import { authorizationState, hasPermission } from '@/auth/authorization'

const props = defineProps({ paymentId: { type: String, default: '' } })
const emit = defineEmits(['changed'])
const prefix = '/gateway-admin/refund-workflow'
const reference = ref('')
const from = ref('')
const to = ref('')
const choices = ref([])
const context = ref(null)
const loading = ref(false)
const error = ref('')
const feedback = ref('')
const amount = ref('')
const reason = ref('')
const confirmed = ref(false)
const pendingAction = ref(null)
const operator = computed(() => String(authorizationState.user?.id ?? ''))
const canRequest = computed(() => hasPermission('payments.create'))
const canApprove = computed(() => hasPermission('payments.update'))
let sequence = 0
let key = null

const labels = {
  requested: 'Awaiting approval', approved: 'Approved', prepared: 'Prepared for execution',
  submitted: 'Submitted', withdrawn: 'Withdrawn', rejected: 'Rejected',
  pending: 'Pending provider outcome', unknown: 'Unknown provider outcome',
  completed: 'Verified completion', failed: 'Verified failure', cancelled: 'Verified cancellation'
}
const reasons = {
  customer_return: 'Customer return', order_cancellation: 'Order cancellation',
  duplicate_payment: 'Duplicate payment', billing_correction: 'Billing correction'
}
const errors = {
  PAYMENT_UNAVAILABLE: 'Choose an online card payment.',
  AMBIGUOUS_PAYMENT_HISTORY: 'The payment history needs reconciliation before refunding.',
  PAYMENT_NOT_REFUNDABLE: 'This payment has no eligible settlement or refundable balance.',
  REFUND_SCOPE_UNAVAILABLE: 'This payment does not belong to an eligible refund environment.',
  INVOICE_ASSOCIATION_CONFLICT: 'The invoice or its refund history requires review.',
  FINANCIAL_REVIEW_REQUIRED: 'Financial or provider evidence needs reconciliation.',
  NO_REFUNDABLE_BALANCE: 'No refundable balance is available for a new request.',
  REFUND_EXCEEDS_BALANCE: 'The requested amount exceeds the current refundable balance.',
  REFUND_OPERATOR_CONFLICT: 'A different authorized operator is required for this decision.',
  REFUND_STATE_CONFLICT: 'The request changed. Refresh it before recording another decision.',
  REFUND_IDEMPOTENCY_CONFLICT: 'This request key was used with different details. Reload the payment before proceeding.',
  INVALID_REFUND_REQUEST: 'Enter a valid amount and reason and confirm the request.'
}
function showError(exception) {
  return errors[exception.response?.data?.code] ||
    ([401, 403].includes(exception.response?.status) ? 'You do not have permission for this action.' : 'Refund workflow is unavailable. Try again after checking the connection and migration.')
}
function money(value) {
  if (typeof value !== 'string' || !/^\d+\.\d{2}$/.test(value)) return '—'
  const [whole, fraction] = value.split('.')
  return `LKR ${BigInt(whole).toLocaleString('en-LK')}.${fraction}`
}

async function selectPayment(id) {
  const request = ++sequence
  loading.value = true
  error.value = ''
  try {
    const { data } = await api.get(`${prefix}/payments/${id}`)
    if (!data || String(data.paymentId) !== String(id) || !Array.isArray(data.requests)) {
      throw new Error('Invalid refund workflow response')
    }
    if (request === sequence) context.value = data
  } catch (exception) {
    if (request === sequence) {
      error.value = showError(exception)
      context.value = null
    }
  } finally {
    if (request === sequence) loading.value = false
  }
}
function openPayment(id) {
  key = null
  amount.value = ''
  reason.value = ''
  feedback.value = ''
  confirmed.value = false
  pendingAction.value = null
  return selectPayment(id)
}
watch(() => props.paymentId, id => { if (id) openPayment(id) }, { immediate: true })
async function findPayment() {
  const request = ++sequence
  error.value = ''
  loading.value = true
  context.value = null
  choices.value = []
  try {
    const { data } = await api.get('/gateway-admin/operations/transactions', {
      params: { reference: reference.value, limit: 10, ...(from.value ? { from: from.value } : {}),
        ...(to.value ? { to: to.value } : {}) }
    })
    if (request !== sequence) return
    choices.value = data.rows
    if (choices.value.length === 1) await openPayment(choices.value[0].paymentId)
    if (choices.value.length === 0) error.value = 'No matching payment was found in the recent reporting window.'
  } catch (exception) {
    if (request === sequence) error.value = showError(exception)
  } finally {
    if (request === sequence) loading.value = false
  }
}
async function createRequest() {
  if (!context.value || !confirmed.value || !canRequest.value || loading.value) return
  const id = context.value.paymentId
  key ??= crypto.randomUUID()
  loading.value = true
  error.value = ''
  feedback.value = ''
  try {
    await api.post(`${prefix}/payments/${id}`, {
      amount: amount.value, reason: reason.value, confirmed: true, idempotencyKey: key
    })
    key = null
    amount.value = ''
    reason.value = ''
    confirmed.value = false
    feedback.value = 'Refund request recorded. A second operator must approve it.'
    emit('changed')
    await selectPayment(id)
  } catch (exception) {
    error.value = showError(exception)
  } finally {
    loading.value = false
  }
}
function actions(row) {
  const own = row.requestedBy === operator.value
  if (own && canRequest.value && ['requested', 'approved', 'prepared'].includes(row.state)) return ['withdraw']
  if (own || !canApprove.value) return []
  if (context.value?.reason && context.value.reason !== 'NO_REFUNDABLE_BALANCE') {
    return ['requested', 'approved'].includes(row.state) ? ['reject'] : []
  }
  if (row.state === 'requested') return ['approve', 'reject']
  if (row.state === 'approved') return ['prepare', 'reject']
  return []
}
async function saveDecision() {
  if (!pendingAction.value || loading.value) return
  const { id, action } = pendingAction.value
  loading.value = true
  error.value = ''
  feedback.value = ''
  try {
    await api.post(`${prefix}/requests/${id}/${action}`, { confirmed: true })
    pendingAction.value = null
    feedback.value = 'Refund decision recorded.'
    emit('changed')
    await selectPayment(context.value.paymentId)
  } catch (exception) {
    error.value = showError(exception)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <section class="refund-panel" aria-labelledby="refund-workflow-title">
    <h2 id="refund-workflow-title">Refund requests and approvals</h2>
    <p>A request holds the amount while it awaits approval. Provider execution is unavailable.</p>
    <form class="refund-controls" @submit.prevent="findPayment">
      <label>Order or payment reference
        <input v-model.trim="reference" type="search" required maxlength="100">
      </label>
      <label>From <input v-model="from" type="date"></label>
      <label>Through <input v-model="to" type="date"></label>
      <button type="submit" :disabled="loading">Find payment</button>
    </form>
    <div v-if="choices.length > 1" class="refund-controls">
      <button v-for="choice in choices" :key="choice.paymentId" type="button"
              @click="openPayment(choice.paymentId)">{{ choice.paymentReference }} · {{ choice.orderReference }}</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="feedback" role="status">{{ feedback }}</p>
    <p v-if="loading" role="status">Loading refund workflow…</p>
    <template v-if="context">
      <h3>{{ context.orderReference }} · {{ context.paymentReference }}</h3>
      <p>Payment status {{ context.paymentStatus }}</p>
      <dl v-if="context.balance" class="balances">
        <div><dt>Original amount</dt><dd>{{ money(context.balance.originalAmount) }}</dd></div>
        <div><dt>Completed refunds</dt><dd>{{ money(context.balance.completedAmount) }}</dd></div>
        <div><dt>Reserved refunds</dt><dd>{{ money(context.balance.reservedAmount) }}</dd></div>
        <div><dt>Available to refund</dt><dd>{{ money(context.balance.availableAmount) }}</dd></div>
      </dl>
      <p v-if="context.reason">{{ errors[context.reason] || 'Refund eligibility requires review.' }}</p>
      <form v-if="canRequest && context.balance && !context.reason" class="refund-controls" @submit.prevent="createRequest">
        <label>Refund amount in LKR
          <input v-model.trim="amount" inputmode="decimal" maxlength="16" required placeholder="0.00">
        </label>
        <button type="button" :disabled="loading" @click="amount = context.balance.availableAmount">Use available balance</button>
        <label>Refund reason
          <select v-model="reason" required>
            <option value="">Select a reason</option>
            <option v-for="(label, value) in reasons" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <label class="confirm"><input v-model="confirmed" type="checkbox" required> Confirm amount and reason</label>
        <button class="primary" :disabled="!confirmed || loading">Submit refund request</button>
      </form>
      <h3>Request history</h3>
      <p v-if="!context.requests.length">No operational refund requests.</p>
      <article v-for="row in context.requests" :key="row.refundId" class="refund-record">
        <div>
          <strong>{{ labels[row.state] }} · {{ money(row.amount) }}</strong>
          <p>{{ reasons[row.reason] }} · {{ row.refundReference }}</p>
          <p>Requested by operator {{ row.requestedBy }} · {{ new Date(row.requestedAt).toLocaleString('en-LK') }}</p>
          <p v-if="row.approvedBy">Approved by operator {{ row.approvedBy }} · {{ new Date(row.approvedAt).toLocaleString('en-LK') }}</p>
          <p v-if="row.providerStatus">{{ labels[row.providerStatus] }}</p>
          <p v-if="row.failureCategory">Provider acceptance requires reconciliation.</p>
        </div>
        <div class="refund-controls">
          <button v-for="action in actions(row)" :key="action" type="button" :disabled="loading"
                  @click="pendingAction = { id: row.refundId, action, amount: row.amount }">
            {{ { approve: 'Approve', reject: 'Reject', withdraw: 'Withdraw', prepare: 'Prepare execution' }[action] }}
          </button>
        </div>
      </article>
      <form v-if="pendingAction" class="refund-controls decision" @submit.prevent="saveDecision">
        <p>Confirm {{ pendingAction.action }} for {{ money(pendingAction.amount) }}.</p>
        <button class="primary" :disabled="loading">Confirm decision</button>
        <button type="button" :disabled="loading" @click="pendingAction = null">Cancel</button>
      </form>
    </template>
  </section>
</template>

<style scoped>
.refund-panel { min-width:0; background:#fff; border:1px solid var(--color-border-light); border-radius:.65rem; padding:1rem; display:grid; gap:.65rem; }
h2 { font-weight:700; font-size:1.15rem; }
h3 { font-weight:650; }
.refund-controls { display:flex; flex-wrap:wrap; align-items:end; gap:.6rem; }
label { display:grid; gap:.25rem; min-width:0; font-size:.88rem; font-weight:600; }
input, select, button { max-width:100%; border:1px solid var(--color-border); border-radius:.4rem; padding:.42rem .65rem; background:white; color:var(--color-text-primary); }
button:disabled { opacity:.55; }
.primary { background:var(--color-primary); color:white; border-color:var(--color-primary); }
.confirm { display:flex; align-items:center; }
.balances { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%, 9rem),1fr)); gap:.5rem; }
.balances div, .refund-record, .decision { border:1px solid var(--color-border-light); border-radius:.45rem; padding:.65rem; }
dt { color:var(--color-text-secondary); }
dd { margin:0; font-weight:650; }
.refund-record { display:flex; justify-content:space-between; flex-wrap:wrap; gap:.55rem; overflow-wrap:anywhere; }
[role='alert'] { color:var(--color-danger); }
</style>
