<script setup>
import { useGatewayOperations } from '@/composables/useGatewayOperations'
import GatewayFilters from '@/components/gateway/GatewayFilters.vue'
import GatewayTable from '@/components/gateway/GatewayTable.vue'
import GatewayPaymentDetails from '@/components/gateway/GatewayPaymentDetails.vue'
import GatewayCaseReview from '@/components/gateway/GatewayCaseReview.vue'


const {
  section, columns, refundStatuses, supportsBacklog,
  sectionFilters, advanced, canReview, filterLabels,
  result, error, loading, filters, page,
  refundPaymentId, notificationPaymentId,
  detail, detailError, detailLoading,
  review, reviewError, reviewSaving, feedback,
  label, display, load, reset, submit,
  closeDetail, openPayment, beginReview, commitReview
} = useGatewayOperations('reconciliation')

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
    <h1>Reconciliation</h1>
    <p>Operational review decisions leave financial conflicts open for reconciliation.</p>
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

  <GatewayCaseReview
    :review="review"
    :review-error="reviewError"
    :review-saving="reviewSaving"
    :label="label"
    @confirm="commitReview"
    @cancel="review = null"
  />
</section>
</template>
