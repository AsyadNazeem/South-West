<script setup>
import { hasPermission } from '@/auth/authorization'
defineProps([
  'detail', 'detailLoading', 'detailError', 'label', 'display'
])
defineEmits(['close'])
</script>

<template>
<div v-if="detail || detailLoading || detailError" class="panel detail">
      <div class="detail-head"><h2>Payment details</h2><button type="button" @click="$emit('close')">Close</button></div>
      <p v-if="detailLoading" role="status">Loading payment…</p>
      <p v-else-if="detailError" role="alert">{{ detailError }}</p>
      <template v-else>
        <dl>
          <template v-for="key in ['orderReference','paymentReference','paymentStatus','amount','reservationState','reconciliationRequired','notificationStatus','maskedRecipient','deliveryAttempts','failureCategory','acceptedAt']" :key="key">
            <dt>{{ label(key) }}</dt><dd>{{ display(key, detail[key]) }}</dd>
          </template>
        </dl>
        <RouterLink v-if="hasPermission('orders.view')" :to="{ name: 'order-details', params: { id: detail.orderId } }">Open order</RouterLink>
        <h3>Invoices</h3>
        <ul><li v-for="invoice in detail.invoices" :key="invoice.id">
          <RouterLink v-if="hasPermission('invoices.view')" :to="{ name: 'invoice-details', params: { id: invoice.id } }">{{ invoice.reference }}</RouterLink>
          <span v-else>{{ invoice.reference }}</span>
          · {{ display('status', invoice.status) }} · {{ display('total', invoice.total) }} · Balance {{ display('balance', invoice.balance) }}
        </li></ul>
        <p v-if="!detail.invoices.length">No invoice found.</p>
        <h3>Payment attempts</h3>
        <ul><li v-for="attempt in detail.attempts" :key="attempt.id">
          {{ attempt.merchantReference }} · {{ display('status', attempt.status) }} · {{ display('provenance', attempt.provenance) }}
          · {{ display('createdAt', attempt.createdAt) }}
          <span v-if="attempt.providerOrderReference"> · Provider order {{ attempt.providerOrderReference }}</span>
          <span v-if="attempt.providerTransactionReference"> · Provider transaction {{ attempt.providerTransactionReference }}</span>
        </li></ul>
        <p v-if="!detail.attempts.length">No attempt has been dispatched.</p>
        <h3>Refund history</h3>
        <ul>
          <li v-for="refund in (detail.refunds || [])" :key="refund.id">
            {{ refund.refundReference }}
            · {{ display('refundAmount', refund.refundAmount) }}
            · {{ display('refundStatus', refund.refundStatus) }}
            · {{ display('createdAt', refund.createdAt) }}
            <span v-if="refund.providerRefundReference">
              · Provider reference {{ refund.providerRefundReference }}
            </span>
          </li>
        </ul>
        <p v-if="!detail.refunds?.length">No refund records found.</p>
        <p v-if="detail.refundHistoryTruncated">
          Showing the latest 50 refunds. Use Refund Management for more records.
        </p>
        <h3>Verified evidence</h3>
        <ul><li v-for="event in detail.evidence" :key="event.id">{{ display('createdAt', event.createdAt) }} · Provider code {{ event.providerStatus }} · {{ event.currency }} {{ event.amount }} · {{ display('status', event.status) }}</li></ul>
        <p v-if="!detail.evidence.length">No verified evidence recorded.</p>
        <h3>Operator reviews and recovery history</h3>
        <ul>
          <li v-for="event in detail.reviews" :key="'review-' + event.id">{{ display('occurredAt', event.occurredAt) }} · Operator {{ event.operatorId }} · {{ label(event.action) }} · {{ label(event.reason) }}</li>
          <li v-for="event in detail.recoveries" :key="'recovery-' + event.id">{{ display('occurredAt', event.occurredAt) }} · Operator {{ event.operatorId }} · Recovery {{ label(event.status) }}</li>
        </ul>
        <p v-if="!detail.reviews.length && !detail.recoveries.length">No recorded operator decisions.</p>
      </template>
    </div>
</template>
