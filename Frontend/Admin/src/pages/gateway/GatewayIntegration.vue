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
  liveCheckoutConfigured: 'Live checkout configured', liveSettlementConfigured: 'Live settlement configured',
  liveOutboxConfigured: 'Live invoice delivery configured',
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

/* =========================
   Settings list
   ========================= */

.panel > dl {
  display: grid;
  grid-template-columns: minmax(200px, 1fr) minmax(0, 1.2fr);
  margin: 0;
  padding: 4px var(--spacing-xl);
}

.panel > dl > dt,
.panel > dl > dd {
  margin: 0;
  padding: 14px 0;
  border-bottom: 1px solid var(--color-border-light);
}

.panel > dl > dt {
  padding-right: var(--spacing-lg);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.panel > dl > dd {
  color: var(--color-text-primary);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  overflow-wrap: anywhere;
}

.panel > dl > :nth-last-child(-n + 2) {
  border-bottom: 0;
}

/* Read-only note */
.panel > dl + p {
  margin: 0;
  padding: 14px var(--spacing-xl);
  border-top: 1px solid var(--color-border-light);
  border-radius: 0 0 var(--radius-lg) var(--radius-lg);
  background: var(--color-hover-bg);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  line-height: 1.6;
}

@media (max-width: 700px) {
  .panel > dl {
    grid-template-columns: 1fr;
    padding: 4px var(--spacing-lg);
  }

  .panel > dl > dt {
    padding: 14px 0 0;
    border-bottom: 0;
  }

  .panel > dl > dd {
    padding: 2px 0 14px;
  }

  .panel > dl > dd:last-of-type {
    border-bottom: 0;
  }

  .panel > dl + p {
    padding: 14px var(--spacing-lg);
  }
}
</style>