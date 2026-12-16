<script setup>
import { useGatewayOperations } from '@/composables/useGatewayOperations'
import GatewayFilters from '@/components/gateway/GatewayFilters.vue'


const {
  section, columns, refundStatuses, supportsBacklog,
  sectionFilters, advanced, canReview, filterLabels,
  result, error, loading, filters, page, liveScope,
  refundPaymentId, notificationPaymentId,
  detail, detailError, detailLoading,
  review, reviewError, reviewSaving, feedback,
  label, display, load, reset, submit,
  closeDetail, openPayment, beginReview, commitReview
} = useGatewayOperations('overview')
const historicalMetrics = {
  attempts: 'Attempts', attemptedOrders: 'Orders with attempts', settledPayments: 'Settled payments',
  settledValue: liveScope ? 'Recorded gross verified card payments · Live' : 'Gross card payments settled · PAYable sandbox', syntheticSettledPayments: 'Settled fixture payments',
  syntheticSettledValue: 'Gross fixture payments settled', signedDeclines: 'Attempts with signed declines',
  verifiedFailures: 'Verified terminal failures', verifiedCancellations: 'Verified terminal cancellations'
}
const backlogMetrics = {
  unresolvedPayments: 'Unresolved payments', inactivePayments: 'Inactive unresolved payments',
  oldestUnresolvedMinutes: 'Oldest unresolved checkout', heldInventoryPayments: 'Unresolved payments holding inventory',
  unresolvedSdkValue: liveScope ? 'Recorded unresolved value · Live' : 'Recorded unresolved value · PAYable sandbox', excludedValuePayments: 'Payments excluded from value',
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
        <p>Recorded unresolved value covers matching {{ liveScope ? 'live' : 'sandbox' }} PAYable payments only. It is separate from collections and bank settlement.</p>
        <div class="metrics">
          <article v-for="(name, key) in backlogMetrics" :key="key" class="panel metric">
            <p>{{ name }}</p><strong>{{ display(key, result[key]) }}</strong>
          </article>
        </div>
        <h2>Historical payment activity · selected dates</h2>
        <div class="metrics">
          <article v-for="(name, key) in (liveScope ? Object.fromEntries(Object.entries(historicalMetrics).filter(([key]) => !['syntheticSettledPayments', 'syntheticSettledValue', 'signedDeclines', 'verifiedFailures', 'verifiedCancellations'].includes(key))) : historicalMetrics)" :key="key" class="panel metric">
            <p>{{ name }}</p><strong>{{ display(key, result[key]) }}</strong>
          </article>
          <article class="panel metric"><p>Gateway application</p><strong>{{ result.applicationEnabled ? 'Enabled by flags' : 'Disabled by flags' }}</strong></article>
        </div>
      </div>

  </template>
</section>
</template>

<style scoped>
.gateway-page {
  width: 100%;
  font-family: var(--font-family);
}

/* =========================
   Page Header
   ========================= */

.page-header {
  margin-bottom: var(--spacing-2xl);
}

.page-header .eyebrow {
  margin-bottom: 6px;
  color: var(--color-primary);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.page-header h1 {
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
}

.page-header p:not(.eyebrow) {
  max-width: 720px;
  margin-top: 5px;
  font-size: var(--font-size-md);
  line-height: 1.6;
  color: var(--color-text-secondary);
}

/* =========================
   Shared card look
   ========================= */

.panel {
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
}

/* =========================
   Status messages
   ========================= */

.gateway-page > p[role="status"]:not(.panel) {
  margin: var(--spacing-lg) 0;
  padding: 12px var(--spacing-lg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-hover-bg);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
}

.empty-state {
  margin-top: var(--spacing-lg);
  padding: 50px var(--spacing-xl);
  text-align: center;
  font-size: var(--font-size-sm);
  color: var(--color-text-muted);
}

.error {
  margin-top: var(--spacing-lg);
  padding: var(--spacing-md) var(--spacing-lg);
  border-color: transparent;
  background: var(--color-danger-bg);
  color: var(--color-danger);
  font-size: var(--font-size-sm);
}

/* =========================
   Overview sections
   ========================= */

.overview {
  display: grid;
  gap: var(--spacing-md);
  margin-top: var(--spacing-xl);
}

.overview h2 {
  margin-top: var(--spacing-lg);
  padding-left: 12px;
  border-left: 3px solid var(--color-primary);
  color: var(--color-text-primary);
  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-bold);
  line-height: 1.3;
}

.overview h2:first-child {
  margin-top: 0;
}

.overview > p {
  max-width: 760px;
  margin-top: -6px;
  padding-left: 15px;
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  line-height: 1.6;
}

/* =========================
   Metric cards
   ========================= */

.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: var(--spacing-lg);
}

.metric {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--spacing-md);
  min-width: 0;
  padding: var(--spacing-lg);
}

.metric p {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  line-height: 1.5;
}

.metric strong {
  color: var(--color-text-primary);
  font-size: 22px;
  font-weight: var(--font-weight-bold);
  line-height: 1.25;
  overflow-wrap: anywhere;
}

/* =========================
   Responsive
   ========================= */

@media (max-width: 700px) {
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--spacing-md);
  }

  .metric {
    padding: var(--spacing-md);
  }

  .metric strong {
    font-size: 19px;
  }
}

@media (max-width: 420px) {
  .metrics {
    grid-template-columns: 1fr;
  }
}
</style>