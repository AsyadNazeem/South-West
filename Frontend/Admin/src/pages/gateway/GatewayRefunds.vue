<script setup>
import { useGatewayOperations } from '@/composables/useGatewayOperations'
import GatewayFilters from '@/components/gateway/GatewayFilters.vue'
import GatewayTable from '@/components/gateway/GatewayTable.vue'
import GatewayPaymentDetails from '@/components/gateway/GatewayPaymentDetails.vue'
import RefundWorkflow from '@/pages/sales/RefundWorkflow.vue'


const {
  section, columns, refundStatuses, supportsBacklog,
  sectionFilters, advanced, canReview, filterLabels,
  result, error, loading, filters, page, liveScope,
  refundPaymentId, notificationPaymentId,
  detail, detailError, detailLoading,
  review, reviewError, reviewSaving, feedback,
  label, display, load, reset, submit,
  closeDetail, openPayment, beginReview, commitReview
} = useGatewayOperations('refunds')

function changePage(nextPage) {
  if (loading.value || nextPage < 1) return
  page.value = nextPage
  load()
}
</script>

<template>
<section class="gateway-page">
  <header class="page-header">
    <p class="eyebrow">Payment Gateway</p>
    <h1>Refund Management</h1>
    <p>{{ liveScope ? 'Live refund history is read-only. Refund initiation is not enabled.' : 'Review sandbox refund history and record operational decisions. The ledger status includes reservations held for approval.' }}</p>
  </header>

  <RefundWorkflow v-if="!liveScope" :payment-id="refundPaymentId" @changed="load" />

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

    <GatewayTable
      :section="section"
      :result="result"
      :columns="columns"
      :page="page"
      :can-review="canReview"
      :label="label"
      :display="display"
      @inspect="openPayment"
      @review="beginReview"
      @change-page="changePage"
    />

  </template>

  <GatewayPaymentDetails
    :detail="detail"
    :detail-loading="detailLoading"
    :detail-error="detailError"
    :label="label"
    :display="display"
    @close="closeDetail"
  />
</section>
</template>


<style scoped>
.gateway-page {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--spacing-lg);
  width: 100%;
  font-family: var(--font-family);
}

/* =========================
   Page Header
   ========================= */

.page-header {
  margin-bottom: calc(var(--spacing-2xl) - var(--spacing-lg));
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
  color: var(--color-text-primary);
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
}

.page-header p:not(.eyebrow) {
  max-width: 720px;
  margin-top: 5px;
  color: var(--color-text-secondary);
  font-size: var(--font-size-md);
  line-height: 1.6;
}

/* =========================
   Cards and status messages
   ========================= */

.panel {
  background: var(--color-surface);
  border: 1px solid var(--color-border-light);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-sm);
}

.gateway-page > p[role="status"]:not(.panel) {
  margin: 0;
  padding: 12px var(--spacing-lg);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-hover-bg);
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
}

.empty-state {
  margin: 0;
  padding: 50px var(--spacing-xl);
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
  text-align: center;
}

.error {
  margin: 0;
  padding: var(--spacing-md) var(--spacing-lg);
  border-color: transparent;
  background: var(--color-danger-bg);
  color: var(--color-danger);
  font-size: var(--font-size-sm);
}
</style>
