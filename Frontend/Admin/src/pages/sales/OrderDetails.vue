<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Check, Copy } from 'lucide-vue-next'
import orderApi from '@/api/orderApi'
import { hasPermission } from '@/auth/authorization'
import {
  buildFullShippingAddress,
  getOrderSummaryRows,
  getShippingDetails
} from '@/utils/orderDetails'

const route = useRoute()
const router = useRouter()

const order = ref(null)
const gatewayOutcomeLabels = {
  not_started: 'Payment session not started',
  created: 'Payment session not started',
  session_requested: 'Payment session requested',
  awaiting_payment: 'Awaiting payment',
  pending_verification: 'Pending verification',
  confirmed: 'Settlement verified',
  terminal_failure: 'Verified failure',
  terminal_cancellation: 'Verified cancellation',
  provider_attempt_failed: 'Card attempt unsuccessful · session unconfirmed',
  unknown: 'Outcome unknown',
  needs_reconciliation: 'Reconciliation required'
}
const loading = ref(true)
const errorMessage = ref('')
const savingStatus = ref(false)
const statusMessage = ref('')
const statusError = ref('')
const statusDialogOpen = ref(false)
const copiedField = ref('')
const copyError = ref('')
const copySection = ref('')
let copyStatusTimer

const modalStatus = ref('')
const statusReason = ref('')
const courierName = ref('')
const trackingNumber = ref('')
const trackingUrl = ref('')
const expectedDeliveryDate = ref('')

watch(modalStatus, nextStatus => {
  if (nextStatus !== 'shipped') trackingUrl.value = ''
})

const statuses = [
  { value: 'pending', label: 'Pending' },
  { value: 'confirmed', label: 'Order Confirmed' },
  { value: 'processing', label: 'Order Ready to Deliver' },
  { value: 'partially_shipped', label: 'Partially Shipped' },
  { value: 'shipped', label: 'Order Handed Over to Courier' },
  { value: 'delivered', label: 'Order Completed' },
  { value: 'cancelled', label: 'Order Cancelled' },
  { value: 'returned', label: 'Order Returned' }
]

const transitionMap = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  partially_shipped: ['shipped', 'cancelled'],
  shipped: ['delivered', 'returned'],
  delivered: ['returned'],
  cancelled: [],
  returned: []
}

const availableStatuses = computed(() => {
  if (!order.value) return []

  const allowed = transitionMap[order.value.status] || []

  return statuses.filter(status =>
    allowed.includes(status.value)
  )
})

const customerName = computed(() => {
  const customer = order.value?.customer

  if (!customer) {
    return order.value?.customer_name || 'Guest Customer'
  }

  return [
    customer.first_name,
    customer.last_name
  ].filter(Boolean).join(' ') || 'Registered Customer'
})

const addresses = computed(() => order.value?.addresses || [])

const billingAddress = computed(() =>
  addresses.value.find(address =>
    String(address.address_type).toLowerCase() === 'billing'
  )
)

const shippingAddress = computed(() =>
  addresses.value.find(address =>
    String(address.address_type).toLowerCase() === 'shipping'
  )
)

const shippingDetails = computed(() =>
  getShippingDetails(shippingAddress.value, customerName.value)
)

const shippingFields = computed(() => [
  { key: 'customerName', label: 'Customer Name', value: shippingDetails.value.customerName },
  { key: 'deliveryAddress', label: 'Delivery Address', value: shippingDetails.value.deliveryAddress },
  { key: 'district', label: 'District', value: shippingDetails.value.district },
  { key: 'area', label: 'Area', value: shippingDetails.value.area },
  { key: 'postalCode', label: 'Postal Code', value: shippingDetails.value.postalCode, optional: true },
  { key: 'phone', label: 'Contact Number', value: shippingDetails.value.phone }
].filter(field => !field.optional || field.value))

const summaryRows = computed(() => getOrderSummaryRows(order.value || {}))

const items = computed(() => order.value?.items || [])
const combos = computed(() => items.value.filter(line => line.type === 'combo'))
const payments = computed(() => order.value?.payments || [])
const deliveries = computed(() => order.value?.deliveries || [])
const promotions = computed(() => order.value?.promotions || [])
const invoices = computed(() => order.value?.invoices || [])

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })

const formatDate = (value, includeTime = false) => {
  if (!value) return '-'

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return String(value)

  return date.toLocaleString('en-GB', includeTime
    ? {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }
    : {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      }
  )
}

const formatLabel = (value) => {
  if (!value) return '-'

  return String(value)
    .replaceAll('_', ' ')
    .replace(/\b\w/g, character => character.toUpperCase())
}

const displayValue = value => value || '-'

const clearCopyStatusLater = () => {
  window.clearTimeout(copyStatusTimer)
  copyStatusTimer = window.setTimeout(() => {
    copiedField.value = ''
    copyError.value = ''
    copySection.value = ''
  }, 2200)
}

const copyValue = async (value, key, section = 'shipping') => {
  copiedField.value = ''
  copyError.value = ''
  copySection.value = section

  if (!value || !navigator.clipboard?.writeText) {
    copyError.value = 'Copy is unavailable in this browser.'
    clearCopyStatusLater()
    return
  }

  try {
    await navigator.clipboard.writeText(value)
    copiedField.value = key
  } catch {
    copyError.value = 'Could not copy. Please select the text manually.'
  }

  clearCopyStatusLater()
}

const copyFullAddress = () => copyValue(
  buildFullShippingAddress(shippingDetails.value),
  'fullAddress'
)

const copyAmount = row => copyValue(
  `${row.negative ? '-' : ''}${Number(row.value || 0).toFixed(2)}`,
  `amount-${row.key}`,
  'summary'
)

const isHttpUrl = value => {
  try {
    const parsed = new URL(value)
    return ['http:', 'https:'].includes(parsed.protocol) && Boolean(parsed.hostname)
  } catch {
    return false
  }
}

const formatAddress = (address) => {
  if (!address) return []

  return [
    address.recipient_name,
    address.phone,
    address.address_line_1,
    address.address_line_2,
    address.city,
    address.state,
    address.postal_code,
    address.country
  ].filter(Boolean)
}

const variantDescription = (variant) => {
  if (!variant) return ''

  const attributes = variant.attributes

  if (attributes && typeof attributes === 'object') {
    if (Array.isArray(attributes)) {
      return attributes.map(attribute => {
        if (typeof attribute === 'string') return attribute

        return [
          attribute.name || attribute.attribute_name,
          attribute.value
        ].filter(Boolean).join(': ')
      }).filter(Boolean).join(' / ')
    }

    return Object.entries(attributes)
      .map(([key, value]) => {
        if (value === null || value === undefined || value === '') {
          return ''
        }

        return `${formatLabel(key)}: ${Array.isArray(value)
          ? value.join(', ')
          : typeof value === 'object'
            ? JSON.stringify(value)
            : value}`
      })
      .filter(Boolean)
      .join(' / ')
  }

  if (typeof attributes === 'string') {
    try {
      const parsed = JSON.parse(attributes)
      if (parsed && typeof parsed === 'object') {
        return Object.entries(parsed)
          .map(([key, value]) => `${formatLabel(key)}: ${value}`)
          .join(' / ')
      }
    } catch {
      return attributes
    }
  }

  return variant.variant_name || ''
}

const itemName = (item) =>
  item.item?.item_name ||
  item.item_name ||
  item.product_name ||
  `Product #${item.item_id || '-'}`

const itemCode = (item) =>
  item.item?.item_code ||
  item.item_code ||
  item.variant?.variant_sku ||
  '-'

const resetStatusDialog = () => {
  statusDialogOpen.value = false
  modalStatus.value = ''
  statusReason.value = ''
  courierName.value = ''
  trackingNumber.value = ''
  trackingUrl.value = ''
  expectedDeliveryDate.value = ''
  statusError.value = ''
}

const openStatusDialog = () => {
  if (!modalStatus.value || !order.value) return

  statusError.value = ''
  statusDialogOpen.value = true
}

const confirmOrderStatus = async () => {
  if (!order.value || !modalStatus.value) return

  statusError.value = ''

  const payload = {
    status: modalStatus.value
  }

  if (['cancelled', 'returned'].includes(modalStatus.value)) {
    if (!statusReason.value.trim()) {
      statusError.value = 'Enter a reason before continuing.'
      return
    }

    payload.reason = statusReason.value.trim()
  }

  if (modalStatus.value === 'shipped') {
    if (!courierName.value.trim() || !trackingNumber.value.trim()) {
      statusError.value = 'Courier name and tracking number are required.'
      return
    }

    payload.courier_name = courierName.value.trim()
    payload.tracking_number = trackingNumber.value.trim()

    if (trackingUrl.value.trim()) {
      if (!isHttpUrl(trackingUrl.value.trim())) {
        statusError.value = 'Enter a valid HTTP or HTTPS tracking link.'
        return
      }
      payload.tracking_url = trackingUrl.value.trim()
    }

    if (expectedDeliveryDate.value) {
      payload.expected_delivery_date = expectedDeliveryDate.value
    }
  }

  savingStatus.value = true

  try {
    const response = await orderApi.updateOrderStatus(
      order.value.id,
      payload
    )

    const emailStatus = response?.email_status

    statusMessage.value = emailStatus === 'failed'
      ? 'Order updated, but the customer email failed.'
      : emailStatus === 'skipped_missing_customer_email'
        ? 'Order updated, but the customer has no email address.'
        : 'Order status updated successfully.'

    resetStatusDialog()
    await loadOrder()
  } catch (error) {
    statusError.value =
      error.response?.data?.message ||
      'Failed to update order status.'
  } finally {
    savingStatus.value = false
  }
}

const loadOrder = async () => {
  loading.value = true
  errorMessage.value = ''
  statusMessage.value = ''

  try {
    const response = await orderApi.getOrderById(route.params.id)

    order.value = response?.data || null

    if (!order.value) {
      errorMessage.value = 'Order details could not be found.'
    }
  } catch (error) {
    console.error('Failed to load order:', error)

    errorMessage.value =
      error.response?.data?.message ||
      'Failed to load order details.'
  } finally {
    loading.value = false
  }
}

const goBack = () => router.push('/admin/sales/orders')
const viewInvoice = id => router.push(`/admin/sales/invoices/${id}`)

watch(() => route.params.id, () => {
  resetStatusDialog()
  loadOrder()
})

onMounted(loadOrder)
onBeforeUnmount(() => window.clearTimeout(copyStatusTimer))
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <button type="button" class="back-link" @click="goBack">
          <span aria-hidden="true">←</span> Back to Orders
        </button>

        <h1>Order Details</h1>
        <p>Review the order, customer information, payment and delivery.</p>
      </div>

      <div v-if="order" class="header-order">
        <span class="order-reference">{{ order.order_number }}</span>
        <span class="status-badge" :class="`status-${order.status}`">
          {{ formatLabel(order.status) }}
        </span>
      </div>
    </div>

    <div v-if="loading" class="state-card">
      Loading order details...
    </div>

    <div v-else-if="errorMessage" class="state-card error-state">
      <strong>Unable to load order</strong>
      <p>{{ errorMessage }}</p>
      <button class="primary-button" @click="loadOrder">Try Again</button>
    </div>

    <template v-else-if="order">
      <div v-if="statusMessage" class="success-message">
        {{ statusMessage }}
      </div>

      <div class="order-overview">
        <div class="overview-card">
          <span class="overview-label">Order Total</span>
          <strong>Rs. {{ formatAmount(order.total_amount) }}</strong>
          <small>{{ order.items?.length || 0 }} product lines</small>
        </div>

        <div class="overview-card">
          <span class="overview-label">Order Date</span>
          <strong>{{ formatDate(order.order_date, true) }}</strong>
          <small>{{ order.order_number }}</small>
        </div>

        <div class="overview-card">
          <span class="overview-label">Payment Status</span>
          <strong>{{ formatLabel(order.payment_status) }}</strong>
          <small>{{ formatLabel(order.order_type) }} order</small>
          <small v-if="order.cardPaymentOutcome">
            {{ gatewayOutcomeLabels[order.cardPaymentOutcome.gatewayStatus] || 'Outcome unconfirmed' }}
          </small>
          <small v-if="order.cardPaymentOutcome?.checkoutActivity === 'inactive'">
            Checkout appears inactive · provider finality unconfirmed
          </small>
          <small v-if="order.cardPaymentOutcome?.gatewayStatus === 'confirmed' && order.cardPaymentOutcome.reconciliationRequired">
            Later evidence requires reconciliation
          </small>
          <small v-if="order.cardPaymentContinuation">
            {{ formatLabel(order.cardPaymentContinuation.reason.toLowerCase()) }}
          </small>
          <small v-for="attempt in order.cardPaymentAttempts" :key="attempt.id">
            Attempt {{ attempt.id }} · {{ formatLabel(attempt.status) }} · {{ attempt.currency }} {{ formatAmount(attempt.amount) }}
            <template v-if="attempt.createdAt"> · {{ formatDate(attempt.createdAt, true) }}</template>
          </small>
        </div>

        <div v-if="order.cardPaymentNotification || order.cardPaymentNotificationUnavailable"
             class="overview-card">
          <span class="overview-label">Paid Invoice Delivery</span>
          <template v-if="order.cardPaymentNotification">
            <strong>{{ order.cardPaymentNotification.status === 'sent' ? 'Accepted by transport' : formatLabel(order.cardPaymentNotification.status) }}</strong>
            <small>{{ order.cardPaymentNotification.recipientMasked || 'Recipient unavailable' }} · {{ order.cardPaymentNotification.attempts }} attempts</small>
            <small v-if="order.cardPaymentNotification.lastAttemptAt">
              Last attempt {{ formatDate(order.cardPaymentNotification.lastAttemptAt, true) }}
            </small>
            <small v-if="order.cardPaymentNotification.nextRetryAt">
              Eligible after {{ formatDate(order.cardPaymentNotification.nextRetryAt, true) }}
            </small>
            <small v-if="order.cardPaymentNotification.leaseExpiresAt">
              Claim expires {{ formatDate(order.cardPaymentNotification.leaseExpiresAt, true) }}
            </small>
            <small v-if="order.cardPaymentNotification.acceptedAt">
              Accepted {{ formatDate(order.cardPaymentNotification.acceptedAt, true) }}
            </small>
            <small v-if="order.cardPaymentNotification.failureCategory">
              {{ formatLabel(order.cardPaymentNotification.failureCategory) }}
            </small>
            <small v-if="order.cardPaymentNotification.acceptanceReferenceSuffix">
              Acceptance reference {{ order.cardPaymentNotification.acceptanceReferenceSuffix }}
            </small>
          </template>
          <small v-else>Delivery status unavailable</small>
        </div>

        <div class="overview-card">
          <span class="overview-label">Fulfilment</span>
          <strong>{{ formatLabel(order.fulfillment_status) }}</strong>
          <small>Current fulfilment status</small>
        </div>
      </div>

      <div class="main-grid">
        <div class="main-column">
          <section class="card">
            <div class="card-header">
              <div>
                <h2>Ordered Products</h2>
                <p>Products and variants included in this order</p>
              </div>
              <span class="count-badge">{{ items.length }} items</span>
            </div>

            <div v-if="!items.length" class="empty-state">
              No order items found.
            </div>

            <div v-else class="table-container">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>SKU</th>
                    <th>Quantity</th>
                    <th>Unit Price</th>
                    <th>Discount</th>
                    <th>Line Total</th>
                  </tr>
                </thead>

                <tbody>
                  <tr v-for="(item, index) in items" :key="item.id || index">
                    <td>
                      <strong>{{ itemName(item) }}</strong><small v-if="item.type === 'combo'">Combo · {{ item.components.length }} included products</small>
                      <small v-if="variantDescription(item.variant)">
                        {{ variantDescription(item.variant) }}
                      </small>
                      <small v-else-if="item.variant?.variant_name">
                        {{ item.variant.variant_name }}
                      </small>
                    </td>
                    <td>{{ itemCode(item) }}</td>
                    <td>{{ item.quantity }}</td>
                    <td>Rs. {{ formatAmount(item.unit_price) }}</td>
                    <td>Rs. {{ formatAmount(item.discount_amount) }}</td>
                    <td>
                      <strong>Rs. {{ formatAmount(item.line_total) }}</strong>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section v-if="combos.length" class="card">
            <div class="card-header"><h2>Combo packing and dispatch</h2><p>Pick the listed quantities. Recorded sourcing locations appear where assigned.</p></div>
            <details v-for="combo in combos" :key="combo.id" class="combo-packing" open>
              <summary>{{ combo.item.item_name }} · {{ combo.item.item_code }} · {{ combo.quantity }} combos</summary>
              <p>Base Rs. {{ formatAmount(combo.base_price) }} · Configured Rs. {{ formatAmount(combo.unit_price) }}
                · Packaging {{ combo.packaging_weight?.value }} {{ combo.packaging_weight?.unit }} per combo
                · Shipment {{ combo.shipment_weight_mg / 1000000 }} kg</p>
              <ul>
                <li v-for="component in combo.components" :key="component.order_item_id">
                  <strong>{{ component.name }} · {{ component.variant_sku }} × {{ component.quantity }}</strong>
                  <p>{{ component.variant_name }} · {{ variantDescription({ attributes: component.attributes }) }}
                    <template v-if="component.location_id">· {{ component.location_name || ('Location ' + component.location_id) }}</template>
                    · {{ component.unit_weight_mg / 1000000 }} kg each</p>
                  <p>Variant addition Rs. {{ formatAmount(component.price_addition) }}
                    · Allocated purchase value Rs. {{ formatAmount(component.allocated_line_total) }}</p>
                  <p v-if="component.warranty">Warranty · {{ component.warranty.name }} · {{ component.warranty.duration_value }} {{ component.warranty.duration_unit }}</p>
                </li>
              </ul>
            </details>
          </section>

          <section class="card">
            <div class="card-header">
              <div>
                <h2>Payment Information</h2>
                <p>Recorded payment transactions</p>
              </div>
              <span class="count-badge">{{ payments.length }} records</span>
            </div>

            <div v-if="!payments.length" class="empty-state">
              No payment records are associated with this order.
            </div>

            <div v-else class="record-list">
              <article
                v-for="payment in payments"
                :key="payment.id"
                class="record-card"
              >
                <div class="record-heading">
                  <strong>Payment #{{ payment.id }}</strong>
                  <span class="status-badge">
                    {{ formatLabel(payment.status || payment.payment_status) }}
                  </span>
                </div>

                <div class="record-grid">
                  <div>
                    <span>Amount</span>
                    <strong>Rs. {{ formatAmount(payment.amount) }}</strong>
                  </div>
                  <div>
                    <span>Method</span>
                    <strong>{{ formatLabel(payment.payment_method || payment.method) }}</strong>
                  </div>
                  <div>
                    <span>Reference</span>
                    <strong>{{ payment.transaction_reference || payment.reference || '-' }}</strong>
                  </div>
                  <div>
                    <span>Date</span>
                    <strong>{{ formatDate(payment.payment_date || payment.paid_at || payment.created_at, true) }}</strong>
                  </div>
                </div>
              </article>
            </div>
          </section>

          <section class="card">
            <div class="card-header">
              <div>
                <h2>Delivery Information</h2>
                <p>Courier and shipment details</p>
              </div>
              <span class="count-badge">{{ deliveries.length }} records</span>
            </div>

            <div v-if="!deliveries.length" class="empty-state">
              No delivery records are associated with this order.
            </div>

            <div v-else class="record-list">
              <article
                v-for="delivery in deliveries"
                :key="delivery.id"
                class="record-card"
              >
                <div class="record-heading">
                  <strong>Delivery #{{ delivery.id }}</strong>
                  <span class="status-badge">
                    {{ formatLabel(delivery.status || delivery.delivery_status) }}
                  </span>
                </div>

                <div class="record-grid">
                  <div>
                    <span>Courier</span>
                    <strong>{{ delivery.courier_name || '-' }}</strong>
                  </div>
                  <div>
                    <span>Tracking Number</span>
                    <strong>{{ delivery.tracking_number || '-' }}</strong>
                  </div>
                  <div>
                    <span>Expected Delivery</span>
                    <strong>{{ formatDate(delivery.expected_delivery_date) }}</strong>
                  </div>
                  <div>
                    <span>Delivered At</span>
                    <strong>{{ formatDate(delivery.delivered_at, true) }}</strong>
                  </div>
                </div>
              </article>
            </div>
          </section>
        </div>

        <aside class="side-column">
          <section class="card">
            <div class="card-header">
              <div>
                <h2>Customer</h2>
                <p>Customer contact information</p>
              </div>
            </div>

            <div class="customer-block">
              <div class="customer-avatar">
                {{ customerName.charAt(0).toUpperCase() }}
              </div>
              <div>
                <strong>{{ customerName }}</strong>
                <span>{{ order.customer_id ? 'Registered Customer' : 'Guest Customer' }}</span>
                <span>{{ order.customer?.email || order.customer_email || '-' }}</span>
                <span>{{ order.customer?.phone || order.customer_phone || '-' }}</span>
              </div>
            </div>
          </section>

          <section class="card">
            <div class="card-header">
              <div>
                <h2>Billing Address</h2>
              </div>
            </div>

            <div v-if="billingAddress" class="address-block">
              <p v-for="(line, index) in formatAddress(billingAddress)" :key="index">
                {{ line }}
              </p>
            </div>
            <div v-else class="empty-state compact">
              No billing address recorded.
            </div>
          </section>

          <section class="card">
            <div class="card-header">
              <div>
                <h2>Shipping Address</h2>
              </div>
              <button
                v-if="shippingAddress"
                type="button"
                class="copy-full-button"
                @click="copyFullAddress"
              >
                <Check v-if="copiedField === 'fullAddress'" :size="15" aria-hidden="true" />
                <Copy v-else :size="15" aria-hidden="true" />
                {{ copiedField === 'fullAddress' ? 'Copied' : 'Copy Full Address' }}
              </button>
            </div>

            <div v-if="shippingAddress" class="shipping-address-grid">
              <div
                v-for="field in shippingFields"
                :key="field.key"
                class="shipping-field"
              >
                <span class="shipping-label">{{ field.label }}</span>
                <span class="shipping-value">{{ displayValue(field.value) }}</span>
                <button
                  type="button"
                  class="copy-field-button"
                  :disabled="!field.value"
                  :aria-label="`Copy ${field.label}`"
                  :title="field.value ? `Copy ${field.label}` : `${field.label} is unavailable`"
                  @click="copyValue(field.value, field.key)"
                >
                  <Check v-if="copiedField === field.key" :size="15" aria-hidden="true" />
                  <Copy v-else :size="15" aria-hidden="true" />
                </button>
              </div>

              <p class="copy-status" aria-live="polite">
                <span v-if="copySection === 'shipping' && copyError" class="copy-error">
                  {{ copyError }}
                </span>
                <span v-else-if="copySection === 'shipping' && copiedField">
                  Copied to clipboard.
                </span>
              </p>
            </div>
            <div v-else class="empty-state compact">
              No shipping address recorded.
            </div>
          </section>

          <section class="card">
            <div class="card-header">
              <div>
                <h2>Order Summary</h2>
              </div>
            </div>

            <div class="summary-lines">
              <div
                v-for="row in summaryRows"
                :key="row.key"
                :class="{ 'summary-total': row.total }"
              >
                <span>{{ row.label }}</span>
                <div class="summary-value">
                  <strong :class="{ 'discount-value': row.negative }">
                    {{ row.negative ? '- ' : '' }}Rs. {{ formatAmount(row.value) }}
                  </strong>
                  <button
                    type="button"
                    class="copy-field-button"
                    :aria-label="`Copy ${row.label} amount`"
                    :title="`Copy ${row.label} amount`"
                    @click="copyAmount(row)"
                  >
                    <Check
                      v-if="copiedField === `amount-${row.key}`"
                      :size="15"
                      aria-hidden="true"
                    />
                    <Copy v-else :size="15" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <p class="copy-status summary-copy-status" aria-live="polite">
                <span v-if="copySection === 'summary' && copyError" class="copy-error">
                  {{ copyError }}
                </span>
                <span v-else-if="copySection === 'summary' && copiedField">
                  Copied to clipboard.
                </span>
              </p>
            </div>
          </section>

          <section class="card">
            <div class="card-header">
              <div>
                <h2>Update Order Status</h2>
                <p>Change the order's current status</p>
              </div>
            </div>

            <div class="status-update">
              <label for="order-status">Current status</label>
              <div class="current-status">
                {{ formatLabel(order.status) }}
              </div>

              <label for="order-status">New status</label>
              <select id="order-status" v-model="modalStatus">
                <option value="">Select next status</option>
                <option
                  v-for="status in availableStatuses"
                  :key="status.value"
                  :value="status.value"
                >
                  {{ status.label }}
                </option>
              </select>

              <button
                type="button"
                class="primary-button full-width"
                :disabled="!modalStatus || savingStatus"
                @click="openStatusDialog"
              >
                Continue
              </button>

              <p class="helper-text">
                Only permitted status transitions are available.
              </p>
            </div>
          </section>

          <section v-if="invoices.length && hasPermission('invoices.view')" class="card">
            <div class="card-header">
              <h2>Invoices</h2>
            </div>
            <div v-for="invoice in invoices" :key="invoice.id" class="invoice-row">
              <div>
                <strong>{{ invoice.invoice_number || `Invoice #${invoice.id}` }}</strong>
                <span>{{ formatLabel(invoice.status) }}</span>
              </div>
              <button type="button" class="invoice-link" @click="viewInvoice(invoice.id)">
                View Invoice
              </button>
            </div>
          </section>

          <section v-if="promotions.length" class="card">
            <div class="card-header">
              <h2>Promotions</h2>
            </div>
            <div v-for="promotion in promotions" :key="promotion.id" class="invoice-row">
              <strong>{{ promotion.name || promotion.code || `Promotion #${promotion.id}` }}</strong>
              <span>Rs. {{ formatAmount(promotion.discount_amount) }}</span>
            </div>
          </section>

          <section v-if="order.notes" class="card">
            <div class="card-header">
              <h2>Order Notes</h2>
            </div>
            <p class="notes-text">{{ order.notes }}</p>
          </section>
        </aside>
      </div>
    </template>

    <div
      v-if="statusDialogOpen"
      class="modal-backdrop"
      @click.self="resetStatusDialog"
    >
      <section
        class="status-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="status-modal-title"
      >
        <h2 id="status-modal-title">Confirm Order Status</h2>
        <p>
          Change this order to
          <strong>{{ formatLabel(modalStatus) }}</strong>?
        </p>

        <div
          v-if="['cancelled', 'returned'].includes(modalStatus)"
          class="form-field"
        >
          <label for="status-reason">Reason *</label>
          <textarea
            id="status-reason"
            v-model="statusReason"
            rows="4"
            maxlength="2000"
            placeholder="Enter the reason"
          />
        </div>

        <template v-if="modalStatus === 'shipped'">
          <div class="form-field">
            <label for="courier-name">Courier Name *</label>
            <input
              id="courier-name"
              v-model="courierName"
              type="text"
              maxlength="150"
              placeholder="Enter courier name"
            />
          </div>

          <div class="form-field">
            <label for="tracking-number">Tracking Number *</label>
            <input
              id="tracking-number"
              v-model="trackingNumber"
              type="text"
              maxlength="150"
              placeholder="Enter tracking number"
            />
          </div>

          <div class="form-field">
            <label for="tracking-url">Courier Tracking Link</label>
            <input
              id="tracking-url"
              v-model="trackingUrl"
              type="url"
              maxlength="2048"
              placeholder="https://courier-company.com/track/..."
            />
          </div>

          <div class="form-field">
            <label for="expected-delivery">Expected Delivery Date</label>
            <input
              id="expected-delivery"
              v-model="expectedDeliveryDate"
              type="date"
            />
          </div>
        </template>

        <p v-if="statusError" class="modal-error">{{ statusError }}</p>

        <div class="modal-actions">
          <button
            type="button"
            class="secondary-button"
            :disabled="savingStatus"
            @click="resetStatusDialog"
          >
            Cancel
          </button>
          <button
            type="button"
            class="primary-button"
            :disabled="savingStatus"
            @click="confirmOrderStatus"
          >
            {{ savingStatus ? 'Updating...' : 'Confirm Update' }}
          </button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.combo-packing { padding: .8rem 1rem; overflow-wrap: anywhere; }
.combo-packing summary { cursor: pointer; font-weight: 700; }
.combo-packing li { margin-block: .6rem; }
.page-container {
  width: 100%;
  font-family: var(--font-family);
  color: var(--color-text-primary);
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 20px;
  margin-bottom: 24px;
}

.page-header h1 {
  margin: 10px 0 5px;
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
}

.page-header p,
.card-header p {
  margin: 5px 0 0;
  color: var(--color-text-secondary);
  font-size: 13px;
}

.back-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-primary);
  cursor: pointer;
  font-weight: 600;
}

.header-order {
  display: flex;
  align-items: center;
  gap: 12px;
}

.order-reference {
  font-weight: 700;
  font-size: 15px;
}

.order-overview {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 15px;
  margin-bottom: 20px;
}

.overview-card,
.card,
.state-card {
  background: var(--color-card, #fff);
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.035);
}

.overview-card {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.overview-label,
.record-grid span,
.summary-lines span {
  color: var(--color-text-secondary);
  font-size: 12px;
}

.overview-card strong {
  font-size: 19px;
  overflow-wrap: anywhere;
}

.overview-card small {
  color: var(--color-text-secondary);
}

.main-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.8fr) minmax(280px, 0.9fr);
  align-items: start;
  gap: 20px;
}

.main-column,
.side-column {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

.card {
  padding: 20px;
  min-width: 0;
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}

.card-header h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.count-badge {
  background: var(--color-background, #f3f4f6);
  color: var(--color-text-secondary);
  padding: 5px 9px;
  border-radius: 20px;
  font-size: 12px;
  white-space: nowrap;
}

.table-container {
  width: 100%;
  overflow-x: auto;
}

table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-size: 13px;
}

th {
  padding: 12px 10px;
  color: var(--color-text-secondary);
  background: var(--color-background, #f8fafc);
  font-weight: 600;
  white-space: nowrap;
}

td {
  padding: 14px 10px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  vertical-align: top;
}

td strong,
td small {
  display: block;
}

td small {
  margin-top: 5px;
  color: var(--color-text-secondary);
  max-width: 260px;
  line-height: 1.5;
}

.record-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.record-card {
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 9px;
  padding: 14px;
}

.record-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}

.record-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.record-grid div {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.record-grid strong {
  font-size: 13px;
  overflow-wrap: anywhere;
}

.customer-block {
  display: flex;
  align-items: center;
  gap: 13px;
}

.customer-avatar {
  width: 43px;
  height: 43px;
  flex: 0 0 43px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--color-primary-light, #eef2ff);
  color: var(--color-primary);
  font-weight: 700;
  font-size: 18px;
}

.customer-block > div:last-child {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.customer-block strong {
  font-size: 14px;
}

.customer-block span {
  font-size: 12px;
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;
}

.address-block {
  line-height: 1.65;
  font-size: 13px;
}

.address-block p {
  margin: 0;
}

.shipping-address-grid {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.shipping-field {
  display: grid;
  grid-template-columns: minmax(105px, 0.8fr) minmax(0, 1.4fr) 30px;
  align-items: center;
  gap: 10px;
  min-height: 39px;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  font-size: 13px;
}

.shipping-label {
  color: var(--color-text-secondary);
  font-size: 12px;
}

.shipping-value {
  min-width: 0;
  overflow-wrap: anywhere;
  font-weight: 600;
}

.copy-field-button,
.copy-full-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--color-border, #e5e7eb);
  background: var(--color-card, #fff);
  color: var(--color-primary);
  cursor: pointer;
}

.copy-field-button {
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 7px;
}

.copy-full-button {
  gap: 6px;
  min-height: 34px;
  padding: 7px 10px;
  border-radius: 8px;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
}

.copy-field-button:hover:not(:disabled),
.copy-full-button:hover {
  background: color-mix(in srgb, var(--color-primary) 8%, white);
}

.copy-field-button:focus-visible,
.copy-full-button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

.copy-field-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.copy-status {
  min-height: 18px;
  margin: 7px 0 0;
  color: #15803d;
  font-size: 12px;
}

.copy-error {
  color: #b91c1c;
}

.summary-lines {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.summary-lines > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}

.summary-lines strong {
  text-align: right;
}

.summary-value {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.summary-copy-status {
  justify-content: flex-end !important;
  min-height: 18px;
  margin: -4px 0 0;
}

.summary-lines .summary-total {
  border-top: 1px solid var(--color-border, #e5e7eb);
  padding-top: 15px;
  margin-top: 3px;
  font-size: 15px;
}

.summary-total strong {
  font-size: 18px;
}

.discount-value {
  color: #15803d;
}

.status-update {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.status-update label,
.form-field label {
  font-size: 12px;
  font-weight: 600;
}

.current-status {
  padding: 10px 12px;
  background: var(--color-background, #f8fafc);
  border: 1px solid var(--color-border, #e5e7eb);
  border-radius: 7px;
  font-size: 13px;
}

.status-update select,
.form-field input,
.form-field textarea {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 7px;
  background: var(--color-card, #fff);
  color: var(--color-text-primary);
  font: inherit;
  font-size: 13px;
}

.helper-text {
  color: var(--color-text-secondary);
  font-size: 11px;
  margin: 2px 0 0;
}

.primary-button,
.secondary-button {
  border: 0;
  border-radius: 7px;
  padding: 10px 15px;
  cursor: pointer;
  font-weight: 600;
  font-size: 13px;
}

.primary-button {
  background: var(--color-primary);
  color: #fff;
}

.secondary-button {
  background: var(--color-background, #f3f4f6);
  color: var(--color-text-primary);
  border: 1px solid var(--color-border, #e5e7eb);
}

.primary-button:disabled,
.secondary-button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.full-width {
  width: 100%;
}

.status-badge {
  display: inline-flex;
  padding: 5px 9px;
  border-radius: 20px;
  background: var(--color-background, #f3f4f6);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.status-pending {
  color: #92400e;
  background: #fef3c7;
}

.status-confirmed,
.status-processing {
  color: #1d4ed8;
  background: #dbeafe;
}

.status-shipped,
.status-partially_shipped {
  color: #6d28d9;
  background: #ede9fe;
}

.status-delivered {
  color: #166534;
  background: #dcfce7;
}

.status-cancelled,
.status-returned {
  color: #b91c1c;
  background: #fee2e2;
}

.invoice-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--color-border, #e5e7eb);
  font-size: 12px;
}

.invoice-row:last-child {
  border-bottom: 0;
}

.invoice-row span {
  color: var(--color-text-secondary);
}

.invoice-row > div {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.invoice-link {
  align-self: center;
  padding: 6px 9px;
  border: 1px solid var(--color-border, #d1d5db);
  border-radius: 7px;
  background: #fff;
  color: var(--color-primary);
  cursor: pointer;
  font: inherit;
  font-weight: 600;
}

.notes-text {
  white-space: pre-wrap;
  font-size: 13px;
  line-height: 1.6;
}

.empty-state,
.state-card {
  padding: 22px;
  color: var(--color-text-secondary);
  font-size: 13px;
}

.empty-state.compact {
  padding: 0;
}

.state-card {
  margin-bottom: 18px;
}

.state-card p {
  margin: 8px 0 15px;
}

.error-state {
  color: #b91c1c;
}

.success-message {
  padding: 12px 15px;
  margin-bottom: 16px;
  border-radius: 8px;
  background: #dcfce7;
  color: #166534;
  font-size: 13px;
}

.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(15, 23, 42, 0.55);
}

.status-modal {
  width: min(100%, 480px);
  max-height: 90vh;
  overflow-y: auto;
  padding: 24px;
  background: var(--color-card, #fff);
  border-radius: 12px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.2);
}

.status-modal h2 {
  margin: 0 0 10px;
  font-size: 19px;
}

.status-modal > p {
  color: var(--color-text-secondary);
  font-size: 13px;
  margin-bottom: 18px;
}

.form-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-bottom: 14px;
}

.modal-error {
  color: #b91c1c;
  font-size: 12px;
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
}

@media (max-width: 1050px) {
  .main-grid {
    grid-template-columns: 1fr;
  }

  .side-column {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
  }
}

@media (max-width: 700px) {
  .page-header {
    align-items: flex-start;
    flex-direction: column;
  }

  .header-order {
    flex-wrap: wrap;
  }

  .order-overview {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .side-column {
    display: flex;
  }

  .card {
    padding: 15px;
  }

  .record-grid {
    grid-template-columns: 1fr;
  }

  .shipping-field {
    grid-template-columns: minmax(90px, 0.75fr) minmax(0, 1.25fr) 30px;
  }

  .copy-full-button {
    flex-shrink: 0;
  }
}
</style>
