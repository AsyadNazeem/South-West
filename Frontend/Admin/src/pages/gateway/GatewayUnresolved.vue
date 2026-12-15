<script setup>
import { useGatewayOperations } from '@/composables/useGatewayOperations'
import GatewayFilters from '@/components/gateway/GatewayFilters.vue'
import GatewayTable from '@/components/gateway/GatewayTable.vue'
import GatewayPaymentDetails from '@/components/gateway/GatewayPaymentDetails.vue'


const {
  section, columns, refundStatuses, supportsBacklog,
  sectionFilters, advanced, canReview, filterLabels,
  result, error, loading, filters, page,
  refundPaymentId, notificationPaymentId,
  detail, detailError, detailLoading,
  review, reviewError, reviewSaving, feedback,
  label, display, load, reset, submit,
  closeDetail, openPayment, beginReview, commitReview
} = useGatewayOperations('unresolved')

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
    <h1>Unresolved Payments</h1>
    <p>Checkout age and time since the latest attempt help prioritize review. Reserved stock stays held until trusted finality is verified.</p>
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
</section>
</template>
