<script setup>
import '@/styles/gateway.css'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import GatewayOverview from '@/pages/gateway/GatewayOverview.vue'
import GatewayTransactions from '@/pages/gateway/GatewayTransactions.vue'
import GatewayAttempts from '@/pages/gateway/GatewayAttempts.vue'
import GatewayUnresolved from '@/pages/gateway/GatewayUnresolved.vue'
import GatewayReconciliation from '@/pages/gateway/GatewayReconciliation.vue'
import GatewayNotifications from '@/pages/gateway/GatewayNotifications.vue'
import GatewayRefunds from '@/pages/gateway/GatewayRefunds.vue'
import GatewayAudit from '@/pages/gateway/GatewayAudit.vue'
import GatewayIntegration from '@/pages/gateway/GatewayIntegration.vue'

const route = useRoute()
const pages = {
  overview: GatewayOverview,
  transactions: GatewayTransactions,
  attempts: GatewayAttempts,
  unresolved: GatewayUnresolved,
  reconciliation: GatewayReconciliation,
  notifications: GatewayNotifications,
  refunds: GatewayRefunds,
  audit: GatewayAudit,
  integration: GatewayIntegration
}
const currentPage = computed(() => pages[route.params.section || 'overview'] || GatewayOverview)
</script>

<template>
  <component :is="currentPage" />
</template>
