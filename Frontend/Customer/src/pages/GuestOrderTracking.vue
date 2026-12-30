<script setup>
import { ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import api from '@/services/api'
import ComboPurchasedLine from '@/components/combo/ComboPurchasedLine.vue'
import { formatComboAmount } from '@/utils/comboCatalogue'

const route = useRoute()
const order = ref(null)
const loading = ref(false)
const error = ref('')
const retry = ref(0)
const label = value => String(value || '').replace(/_/g, ' ')

watch([() => route.params.orderId, retry], async ([id], _old, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  order.value = null
  loading.value = true
  error.value = ''
  try {
    const token = sessionStorage.getItem('guestCheckoutToken')
    const result = await api.get('/guest-checkout/orders/' + encodeURIComponent(id) + '/tracking', {
      signal: controller.signal, headers: { 'x-guest-checkout-token': token || '' }
    })
    if (!controller.signal.aborted) order.value = result.data.data
  } catch (failure) {
    if (!controller.signal.aborted) error.value = failure.response?.data?.message || 'Tracking is temporarily unavailable.'
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}, { immediate: true })
</script>

<template>
  <main class="tracking">
    <h1>Track your order</h1>
    <p v-if="loading" role="status">Loading order…</p>
    <div v-else-if="error" role="alert"><p>{{ error }}</p><button @click="retry++">Try again</button></div>
    <template v-else-if="order">
      <h2>{{ order.order_number }}</h2>
      <p class="status">{{ label(order.status) }}</p>
      <ul class="tracking-items">
        <li v-for="line in order.items" :key="line.id">
          <ComboPurchasedLine v-if="line.type === 'combo'" :line="line" />
          <div v-else>{{ line.item?.item_name }} × {{ line.quantity }} · {{ formatComboAmount(line.line_total) }}</div>
        </li>
      </ul>
      <p><strong>Order total {{ formatComboAmount(order.total_amount) }}</strong></p>
      <section aria-label="Delivery">
        <h2>Delivery</h2>
        <p v-if="!order.deliveries.length">Tracking details will appear after dispatch.</p>
        <p v-for="(delivery, index) in order.deliveries" :key="index">
          {{ label(delivery.delivery_status) }} · {{ delivery.courier_name }} {{ delivery.tracking_number }}
        </p>
      </section>
    </template>
  </main>
</template>

<style scoped>
.tracking { max-width: 58rem; margin: auto; padding: clamp(1rem, 5vw, 3rem); overflow-wrap: anywhere; }
.tracking-items { padding: 0; list-style: none; }
.tracking-items li { padding-block: .65rem; border-bottom: 1px solid #dce3ec; }
.status { text-transform: capitalize; }
</style>
