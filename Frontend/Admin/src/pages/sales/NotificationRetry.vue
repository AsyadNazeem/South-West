<script setup>
import { computed, ref, watch } from 'vue'
import api from '@/api/axios'
import { hasPermission } from '@/auth/authorization'

const props = defineProps({ paymentId: { type: String, required: true } })
const emit = defineEmits(['changed'])
const data = ref(null)
const loading = ref(false)
const saving = ref(false)
const confirming = ref(false)
const feedback = ref('')
const error = ref('')
const key = ref(null)
const canSchedule = computed(() => hasPermission('payments.update') && data.value?.canRetry === true)
let readSequence = 0

const reasons = {
  eligible: 'Delivery was never accepted. One additional attempt is available.',
  accepted: 'The transport already accepted this notification.',
  active_claim: 'A worker currently holds the delivery claim.',
  interrupted_claim: 'The previous claim expired. Delivery acceptance needs review.',
  acceptance_unknown: 'Delivery acceptance is unknown. Review the transport records.',
  awaiting_delivery: 'The notification is already awaiting delivery.',
  automatic_retry_scheduled: 'An automatic retry is already scheduled.',
  manual_retry_scheduled: 'The manual retry is already queued.',
  manual_allowance_used: 'The single manual retry allowance has been used.',
  recipient_invalid: 'The original recipient snapshot is missing or invalid.',
  recipient_changed: 'The account no longer has the original verified recipient address.',
  recipient_rejected: 'The transport rejected the recipient permanently.',
  reconciliation_required: 'Resolve the payment reconciliation case before delivery.',
  financial_state_conflict: 'The payment or invoice does not qualify for delivery.',
  preparation_failed: 'The invoice data could not be loaded.',
  render_failed: 'The invoice PDF could not be rendered.',
  document_unavailable: 'A valid final invoice PDF is unavailable.',
  retry_exhausted: 'The automatic allowance ended without sufficient retry evidence.',
  delivery_history_requires_review: 'The delivery history does not establish that retry is safe.'
}
const statusLabels = { sent: 'Accepted by transport', pending: 'Pending', processing: 'Processing', failed: 'Failed' }
const dateTime = new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Colombo' })
const timestamp = value => Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : '—'
const label = value => value ? String(value).replaceAll('_', ' ') : '—'
const path = payment => '/gateway-admin/notification-retries/' + payment

async function load(payment) {
  const sequence = ++readSequence
  loading.value = true
  try {
    const response = await api.get(path(payment))
    const result = response.data
    if (String(result?.paymentId) !== payment || !Array.isArray(result.audit)) throw Error('Invalid response')
    if (sequence === readSequence) data.value = result
  } catch {
    if (sequence === readSequence) {
      data.value = null
      error.value = 'Notification retry eligibility could not be loaded.'
    }
  } finally {
    if (sequence === readSequence) loading.value = false
  }
}
watch(() => props.paymentId, payment => {
  confirming.value = false
  key.value = null
  data.value = null
  feedback.value = ''
  error.value = ''
  saving.value = false
  load(payment)
}, { immediate: true })

async function schedule() {
  if (!confirming.value || !canSchedule.value || saving.value || loading.value) return
  const payment = props.paymentId
  key.value ??= crypto.randomUUID()
  saving.value = true
  error.value = ''
  try {
    await api.post(path(payment), { confirmed: true, idempotencyKey: key.value })
    if (props.paymentId !== payment) return
    confirming.value = false
    feedback.value = 'Notification retry queued.'
    emit('changed')
    await load(payment)
  } catch (exception) {
    if (props.paymentId !== payment) return
    const reason = exception.response?.data?.reason
    if (exception.response?.status === 409) {
      confirming.value = false
      await load(payment)
    }
    error.value = reasons[reason] || (exception.response?.status === 403
      ? 'You do not have permission to schedule a notification retry.'
      : 'The retry could not be confirmed. Check the notification status before trying again.')
  } finally {
    if (props.paymentId === payment) saving.value = false
  }
}
</script>

<template>
  <section class="retry-panel" aria-labelledby="notification-retry-title">
    <h2 id="notification-retry-title">Notification delivery and retry</h2>
    <p v-if="loading" role="status">Checking retry eligibility…</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="feedback" role="status">{{ feedback }}</p>
    <template v-if="data">
      <p>{{ data.orderReference }} · {{ data.paymentReference }}</p>
      <dl>
        <dt>Event</dt><dd>{{ label(data.event) }}</dd>
        <dt>Recipient</dt><dd>{{ data.recipientMasked || 'Unavailable' }}</dd>
        <dt>Delivery status</dt><dd>{{ statusLabels[data.status] || 'Unavailable' }}</dd>
        <dt>Delivery attempts</dt><dd>{{ data.attempts }}</dd>
        <dt>Last attempt</dt><dd>{{ timestamp(data.lastAttemptAt) }}</dd>
        <dt>Next retry</dt><dd>{{ timestamp(data.nextRetryAt) }}</dd>
        <dt>Lease expiry</dt><dd>{{ timestamp(data.leaseExpiresAt) }}</dd>
        <dt>Failure category</dt><dd>{{ label(data.failureCategory) }}</dd>
        <dt>Acceptance reference</dt><dd>{{ data.acceptanceReferenceSuffix || '—' }}</dd>
        <dt>Manual retry</dt><dd>{{ reasons[data.reason] || 'Operator review required.' }}</dd>
      </dl>
      <button v-if="canSchedule && !confirming && !loading" type="button" class="primary" @click="confirming = true">
        Retry Notification
      </button>
      <form v-if="canSchedule && confirming" class="confirmation" @submit.prevent="schedule">
        <p>Queue one additional attempt for {{ data.recipientMasked }}?</p>
        <button type="submit" class="primary" :disabled="saving || loading">Confirm retry</button>
        <button type="button" :disabled="saving" @click="confirming = false">Cancel</button>
      </form>
      <h3>Manual retry audit</h3>
      <p v-if="!data.audit.length">No manual retry has been recorded.</p>
      <ul v-else>
        <li v-for="entry in data.audit" :key="entry.id">
          {{ timestamp(entry.requestedAt) }} · Operator {{ entry.operatorId }} ·
          {{ label(entry.previousStatus) }} · {{ label(entry.previousFailure) }} · {{ entry.previousAttempts }} prior attempts ·
          Queued for {{ timestamp(entry.scheduledAt) }} · {{ entry.correlationId }}
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.retry-panel { min-width:0; display:grid; gap:.65rem; padding:1rem; border:1px solid var(--color-border-light); border-radius:.65rem; background:white; }
h2 { font-weight:700; font-size:1.1rem; }
h3, dt { font-weight:650; }
dl { display:grid; grid-template-columns:minmax(7rem, 12rem) minmax(0,1fr); gap:.35rem .75rem; }
dd { margin:0; overflow-wrap:anywhere; }
li { overflow-wrap:anywhere; }
.confirmation { display:flex; gap:.55rem; align-items:center; flex-wrap:wrap; }
button { border:1px solid var(--color-border); border-radius:.4rem; padding:.42rem .65rem; width:fit-content; }
.primary { color:white; background:var(--color-primary); border-color:var(--color-primary); }
[role='alert'] { color:var(--color-danger); }
</style>
