<script setup>
import { useGatewayOperations } from '@/composables/useGatewayOperations'
import GatewayFilters from '@/components/gateway/GatewayFilters.vue'


const {
  section, columns, refundStatuses, supportsBacklog,
  sectionFilters, advanced, canReview, filterLabels,
  result, error, loading, filters, page,
  refundPaymentId, notificationPaymentId,
  detail, detailError, detailLoading,
  review, reviewError, reviewSaving, feedback,
  label, display, load, reset, submit,
  closeDetail, openPayment, beginReview, commitReview
} = useGatewayOperations('overview')
const historicalMetrics = {
  attempts: 'Attempts', attemptedOrders: 'Orders with attempts', settledPayments: 'Settled payments',
  settledValue: 'Gross card payments settled · SDK sandbox', syntheticSettledPayments: 'Settled fixture payments',
  syntheticSettledValue: 'Gross fixture payments settled', signedDeclines: 'Attempts with signed declines',
  verifiedFailures: 'Verified terminal failures', verifiedCancellations: 'Verified terminal cancellations'
}
const backlogMetrics = {
  unresolvedPayments: 'Unresolved payments', inactivePayments: 'Inactive unresolved payments',
  oldestUnresolvedMinutes: 'Oldest unresolved checkout', heldInventoryPayments: 'Unresolved payments holding inventory',
  unresolvedSdkValue: 'Recorded unresolved value · SDK sandbox', excludedValuePayments: 'Payments excluded from value',
  reconciliationCases: 'Open financial reconciliation cases', deliveryFailures: 'Notifications requiring review',
  ambiguousDeliveries: 'Ambiguous transport acceptance', pendingRefunds: 'Pending or unknown refunds'
}
</script>

<template>
<section class="gateway-page">
  <header class="page-header">
    <p class="eyebrow">Payment Gateway</p>
    <h1>Overview</h1>
    <p>The date filters apply to historical payment activity. The default range is the last 30 Colombo calendar days.</p>
  </header>

  <GatewayFilters
    :section="section"
    :filters="filters"
    :supports-backlog="supportsBacklog"
    :refund-statuses="refundStatuses"
    :advanced="advanced"
    :section-filters="sectionFilters"
    :filter-labels="filterLabels"
    :columns="columns"
    :label="label"
    :display="display"
    @apply="submit"
    @reset="reset"
  />

  <p v-if="feedback" role="status">{{ feedback }}</p>
  <p v-if="loading" class="panel empty-state" role="status">Loading gateway data…</p>
  <p v-else-if="error" class="error panel" role="alert">{{ error }}</p>
  <template v-else-if="result">
      <div class="overview">
        <h2>Current operational backlog · all ages</h2>
        <p>Recorded unresolved value covers matching SDK sandbox payments only. It is separate from collections and bank settlement.</p>
        <div class="metrics">
          <article v-for="(name, key) in backlogMetrics" :key="key" class="panel metric">
            <p>{{ name }}</p><strong>{{ display(key, result[key]) }}</strong>
          </article>
        </div>
        <h2>Historical payment activity · selected dates</h2>
        <div class="metrics">
          <article v-for="(name, key) in historicalMetrics" :key="key" class="panel metric">
            <p>{{ name }}</p><strong>{{ display(key, result[key]) }}</strong>
          </article>
          <article class="panel metric"><p>Gateway application</p><strong>{{ result.applicationEnabled ? 'Enabled by flags' : 'Disabled by flags' }}</strong></article>
        </div>
      </div>

  </template>
</section>
</template>
