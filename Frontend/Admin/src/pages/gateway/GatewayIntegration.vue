<script setup>
import { useGatewayOperations } from '@/composables/useGatewayOperations'


const {
  section, columns, refundStatuses, supportsBacklog,
  sectionFilters, advanced, canReview, filterLabels,
  result, error, loading, filters, page,
  refundPaymentId, notificationPaymentId,
  detail, detailError, detailLoading,
  review, reviewError, reviewSaving, feedback,
  label, display, load, reset, submit,
  closeDetail, openPayment, beginReview, commitReview
} = useGatewayOperations('integration')
const integrationLabels = {
  application: 'Application environment', environment: 'Gateway environment', transport: 'Selected transport',
  applicationEnabled: 'Gateway application flags enabled', sandboxCheckoutFlag: 'Sandbox checkout flag',
  sandboxSettlementFlag: 'Sandbox settlement flag', livePaymentFlag: 'Live payment flag',
  merchantCredentialsPresent: 'Merchant credentials present', businessCredentialsPresent: 'Business credentials present',
  returnOrigin: 'Return origin', webhookOrigin: 'Webhook origin', workerRegistered: 'Notification worker registered',
  externalTransportRegistered: 'External transport registered', authoritativeInquiryAvailable: 'Authoritative provider inquiry'
}
</script>

<template>
<section class="gateway-page">
  <header class="page-header">
    <p class="eyebrow">Payment Gateway</p>
    <h1>Integration Status</h1>
    <p>Review the current payment gateway configuration.</p>
  </header>

  <p v-if="feedback" role="status">{{ feedback }}</p>
  <p v-if="loading" class="panel empty-state" role="status">Loading gateway data…</p>
  <p v-else-if="error" class="error panel" role="alert">{{ error }}</p>
  <template v-else-if="result">
      <div class="panel">
        <dl>
          <template v-for="(name, key) in integrationLabels" :key="key">
            <dt>{{ name }}</dt><dd>{{ display(key, result[key]) }}</dd>
          </template>
        </dl>
        <p>Configuration is read-only. Effective checkout availability also depends on runtime security checks. Provider inquiry and external email delivery require approval and integration verification.</p>
      </div>

  </template>
</section>
</template>
