import { computed, ref, watch, onBeforeUnmount } from 'vue'
import api from '@/api/axios'
import { hasPermission } from '@/auth/authorization'

const pages = {
  overview: 'Overview', transactions: 'Transactions', attempts: 'Payment Attempts',
  unresolved: 'Unresolved Payments', reconciliation: 'Reconciliation',
  notifications: 'Notifications', refunds: 'Refund Management', audit: 'Audit Log', integration: 'Integration Status'
}
const ageLabels = {
  under_day: 'Under 24 hours', days_1_7: '1 to 7 days', days_8_30: '8 to 30 days',
  days_31_90: '31 to 90 days', over_90_days: 'Over 90 days'
}
const backlogSections = ['unresolved', 'reconciliation', 'notifications', 'refunds']
const filterSelects = {
  paymentStatus: ['unpaid', 'pending', 'authorized', 'partially_paid', 'paid', 'failed', 'cancelled', 'refunded', 'partially_refunded'],
  attemptStatus: ['not_started', 'created', 'session_requested', 'awaiting_payment', 'confirmed', 'unknown', 'failed', 'cancelled', 'expired'],
  customer: ['registered', 'guest'], provenance: ['legacy_unknown', 'payable_sdk_sandbox', 'payable_direct_sandbox', 'synthetic_test', 'live_provider'],
  notification: ['pending', 'sent', 'processing', 'retry_scheduled', 'exhausted', 'acceptance_unknown',
    'recipient_invalid', 'recipient_changed', 'recipient_rejected', 'reconciliation_required', 'render_failed', 'document_unavailable'],
  reconciliation: ['required', 'clear']
}
const filterLabels = {
  paymentStatus: 'Financial status', attemptStatus: 'Attempt status', customer: 'Customer type',
  provenance: 'Transport provenance', notification: 'Notification status', reconciliation: 'Financial reconciliation'
}
const tableColumns = {
  refunds: ['orderReference', 'paymentReference', 'refundReference',
    'originalAmount', 'refundAmount', 'refundStatus', 'completedAmount',
    'reservedAmount', 'remainingAmount', 'paymentStatus',
    'providerRefundReference', 'createdAt', 'updatedAt'],
  transactions: ['orderReference', 'paymentReference', 'customer', 'amount', 'paymentStatus', 'attemptStatus', 'reconciliationRequired', 'initiatedAt', 'settledAt', 'notificationStatus'],
  attempts: ['orderReference', 'merchantReference', 'provenance', 'amount', 'attemptStatus', 'signedDecline', 'terminalOutcome', 'inactive', 'dispatcherCode', 'initiatedAt'],
  unresolved: ['orderReference', 'paymentReference', 'merchantReference', 'amount', 'currency', 'paymentStatus', 'attemptStatus', 'environment', 'provenance', 'signedDecline', 'reconciliationRequired', 'inactive', 'reservationState', 'checkoutAt', 'initiatedAt', 'ageMinutes'],
  reconciliation: ['orderReference', 'caseKind', 'reviewStatus', 'assignedOperatorId', 'reason', 'merchantReference', 'expectedAmount', 'observedAmount', 'observedCurrency', 'paymentStatus', 'reservationState', 'detectedAt'],
  notifications: ['orderReference', 'paymentReference', 'eventType', 'maskedRecipient', 'notificationStatus', 'deliveryAttempts', 'lastAttemptAt', 'nextRetryAt', 'leaseExpiresAt', 'failureCategory', 'acceptedAt', 'acceptanceSuffix'],
  audit: ['occurredAt', 'operatorId', 'caseId', 'action', 'reason']
}
export function useGatewayOperations(sectionName) {
const section = computed(() => sectionName)
const liveScope = globalThis.location?.origin === 'https://admin.southwest.lk'
const columns = computed(() => (tableColumns[section.value] ?? [])
  .filter(key => !liveScope || !['signedDecline', 'terminalOutcome'].includes(key)))
const refundStatuses = ['pending', 'unknown', 'completed', 'failed', 'cancelled']
const supportsBacklog = computed(() => backlogSections.includes(section.value))
const sectionFilters = computed(() => section.value === 'unresolved' ? {
  ...filterSelects, environment: liveScope ? ['live', 'unclassified'] : ['sandbox', 'unclassified'], inactivity: ['inactive', 'recent'],
  reservationState: ['none', 'reserved', 'released', 'consumed', 'mixed'], age: Object.keys(ageLabels),
  provenance: liveScope ? ['live_provider', 'unclassified'] : ['payable_sdk_sandbox', 'payable_direct_sandbox', 'synthetic_test', 'legacy_unknown', 'unclassified']
} : liveScope ? { ...filterSelects, provenance: ['live_provider'] } : filterSelects)
const advanced = computed(() => !['overview', 'audit', 'integration'].includes(section.value))
const canReview = computed(() => hasPermission('payments.update'))
const result = ref(null)
const error = ref('')
const loading = ref(false)
const filters = ref({})
const applied = ref({})
const page = ref(1)
const refundPaymentId = ref('')
const notificationPaymentId = ref('')
const detail = ref(null)
const detailError = ref('')
const detailLoading = ref(false)
const review = ref(null)
const reviewError = ref('')
const reviewSaving = ref(false)
const feedback = ref('')
const endpoint = '/gateway-admin/operations'
const currency = new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR' })
const dateTime = new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Colombo' })
let request = 0
let detailRequest = 0

function label(value) {
  const formatted = String(value).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()
  return formatted.charAt(0).toUpperCase() + formatted.slice(1)
}

function display(key, value) {
  if (value == null || value === '') return '—'
  if (key === 'age') return ageLabels[value]
  if (key === 'ageMinutes' || key === 'oldestUnresolvedMinutes') {
    const minutes = Number(value)
    return minutes >= 1440 ? Math.floor(minutes / 1440) + ' d ' + Math.floor(minutes % 1440 / 60) + ' h'
      : minutes >= 60 ? Math.floor(minutes / 60) + ' h ' + minutes % 60 + ' min' : minutes + ' min'
  }
  if (key === 'transport') return ({ jsdk: 'PAYable JSDK', sdk: 'PAYable JSDK',
    direct_api: 'PAYable Direct API', invalid: 'Invalid configuration' })[value] ?? value
  if (key === 'provenance' && value === 'payable_direct_sandbox') return 'PAYable Direct API sandbox'
  if (key === 'notificationStatus' && value === 'sent') return 'Accepted by transport'
  if (['amount', 'expectedAmount', 'settledValue', 'syntheticSettledValue', 'unresolvedSdkValue', 'total', 'balance',
    'originalAmount', 'refundAmount', 'completedAmount',
    'reservedAmount', 'remainingAmount'].includes(key)) return currency.format(value)
  if (key === 'observedAmount') return value
  if (key.endsWith('At')) return Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : '—'
  if (typeof value === 'boolean' || ['reconciliationRequired', 'signedDecline', 'inactive'].includes(key)) return Number(value) ? 'Yes' : 'No'
  if (['action', 'reason', 'status', 'refundStatus', 'paymentStatus', 'attemptStatus', 'reviewStatus', 'terminalOutcome',
    'notificationStatus', 'eventType', 'provenance', 'failureCategory', 'reservationState', 'dispatcherCode', 'environment', 'inactivity'].includes(key)) return label(value)
  return value
}

function failure(exception) {
  if ([401, 403].includes(exception.response?.status)) return 'You do not have permission for this operation.'
  if (exception.response?.status === 400) return 'Check the filters or review decision and try again.'
  if (exception.response?.status === 404) return 'The selected record is unavailable.'
  return 'Gateway operations could not be loaded. Check the integration configuration and try again.'
}

async function load() {
  const sequence = ++request
  loading.value = true
  error.value = ''
  try {
    const { data } = await api.get(`${endpoint}/${section.value}`, {
      params: { ...applied.value, page: page.value, limit: 25 }
    })
    if (sequence === request) result.value = data
  } catch (exception) {
    if (sequence === request) {
      result.value = null
      error.value = failure(exception)
    }
  } finally {
    if (sequence === request) loading.value = false
  }
}
function reset() {
  const backlog = supportsBacklog.value
  filters.value = {
    ...Object.fromEntries(Object.keys(sectionFilters.value).map(key => [key, ''])),
    refundStatus: '', sort: backlog ? 'oldest' : 'newest', ...(backlog ? { mode: 'backlog' } : {})
  }
  applied.value = backlog ? { mode: 'backlog', sort: 'oldest' } : {}
  page.value = 1
  feedback.value = ''
  load()
}
function submit() {
  applied.value = Object.fromEntries(Object.entries(filters.value).filter(([key, value]) => value && (filters.value.mode !== 'backlog' || !['from', 'to'].includes(key))))
  page.value = 1
  load()
}
function closeDetail() {
  notificationPaymentId.value = ''
  detailRequest++
  detail.value = null
  detailError.value = ''
  detailLoading.value = false
}
async function openPayment(row) {
  if (section.value === 'notifications' && !liveScope) {
    notificationPaymentId.value = String(row.paymentId)
    return
  }
  if (section.value === 'refunds' && !liveScope) refundPaymentId.value = String(row.paymentId)
  const sequence = ++detailRequest
  detail.value = null
  detailError.value = ''
  detailLoading.value = true
  try {
    const { data } = await api.get(`${endpoint}/payment/${row.paymentId}`)
    if (sequence === detailRequest) detail.value = data
  } catch (exception) {
    if (sequence === detailRequest) detailError.value = failure(exception)
  } finally {
    if (sequence === detailRequest) detailLoading.value = false
  }
}
function beginReview(row) {
  if (!canReview.value) return
  reviewError.value = ''
  feedback.value = ''
  review.value = { id: row.id, action: 'acknowledged', reason: 'evidence_reviewed' }
}
async function commitReview() {
  if (!review.value || !canReview.value || reviewSaving.value) return
  const { id, action, reason } = review.value
  reviewSaving.value = true
  reviewError.value = ''
  try {
    await api.post(`${endpoint}/reconciliation/${id}/review`, { action, reason })
    review.value = null
    feedback.value = 'Operational case activity recorded.'
    await load()
  } catch (exception) {
    reviewError.value = failure(exception)
  } finally {
    reviewSaving.value = false
  }
}
watch(section, () => {
  closeDetail()
  review.value = null
  result.value = null
  reset()
}, { immediate: true })

onBeforeUnmount(() => {
  request++
  detailRequest++
})

return {
  section, columns, refundStatuses, supportsBacklog, liveScope,
  sectionFilters, advanced, canReview, filterLabels,
  result, error, loading, filters, page,
  refundPaymentId, notificationPaymentId,
  detail, detailError, detailLoading,
  review, reviewError, reviewSaving, feedback,
  label, display, load, reset, submit,
  closeDetail, openPayment, beginReview, commitReview
}
}
