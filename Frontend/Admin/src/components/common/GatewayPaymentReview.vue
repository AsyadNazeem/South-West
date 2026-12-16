<script setup>
import { ref, watch, onBeforeUnmount } from 'vue'
import api from '@/api/axios'
import { createGatewayAdminApi } from '@/api/gatewayAdminApi'
import { hasPermission } from '@/auth/authorization'

const props = defineProps({
    paymentId: {
        type: [String, Number],
        default: null
    },
    queue: {
        type: Boolean,
        default: false
    }
})

const gateway = createGatewayAdminApi(api)

const liveScope = globalThis.location?.origin === 'https://admin.southwest.lk'
const environment = ref(liveScope ? 'live' : 'sandbox')
const result = ref(null)
const loading = ref(false)
const error = ref('')
const opened = ref(false)
const recovering = ref('')
const recoveryMessage = ref('')

let sequence = 0

function label(value) {
    return String(value ?? 'Not available')
        .replaceAll('_', ' ')
        .replace(/\b\w/g, c => c.toUpperCase())
}

async function load() {
    const request = ++sequence

    result.value = null
    error.value = ''
    loading.value = true

    try {
        const data = props.queue
            ? await gateway.getReconciliationQueue(
                environment.value
            )
            : await gateway.getPaymentOverview(
                props.paymentId
            )

        if (request !== sequence) return

        result.value = data
    } catch {
        if (request !== sequence) return

        error.value =
            'Gateway information is currently unavailable. ' +
            'No financial status has been changed.'
    } finally {
        if (request === sequence) {
            loading.value = false
        }
    }
}

async function recover(item) {
    if (
        liveScope || !hasPermission('payments.update') ||
        item?.provider !== 'payable' ||
        item?.environment !== 'sandbox' ||
        item?.status !== 'needs_reconciliation' ||
        item?.reconciliationReasons?.length ||
        !/^[a-f0-9]{64}$/.test(item?.event_digest || '')
    ) return

    if (!window.confirm(
        'Reprocess this stored, verified PAYable notification? ' +
        'The system will recheck its signature and payment records. ' +
        'No payment will be manually marked as paid.'
    )) return

    recovering.value = item.event_digest
    recoveryMessage.value = ''
    try {
        const outcome = await gateway.recoverPaymentEvidence(item.event_digest)
        recoveryMessage.value = outcome.status === 'settled'
            ? 'Verified payment reconciliation completed.'
            : outcome.status === 'needs_reconciliation'
                ? 'Evidence remains in reconciliation for manual review.'
                : 'Recovery did not complete. No payment was manually changed.'
        await load()
    } catch {
        recoveryMessage.value =
            'Recovery is unavailable or limited. No manual payment status was applied.'
    } finally {
        recovering.value = ''
    }
}

function toggle() {
    opened.value = !opened.value

    if (opened.value) {
        load()
    } else {
        sequence++
        loading.value = false
        result.value = null
        error.value = ''
    }
}

watch(() => props.paymentId, () => {
    if (opened.value) load()
})

watch(environment, () => {
    if (opened.value && props.queue) load()
})

onBeforeUnmount(() => {
    sequence++
})
</script>

<template>
    <section class="gateway-review">
        <div class="gateway-heading">
            <div>
                <h3>
                    {{ queue
                        ? 'Gateway Reconciliation'
                        : 'Gateway Payment Details' }}
                </h3>
                <p>Read-only financial information</p>
            </div>

            <button type="button" @click="toggle">
                {{ opened ? 'Hide' : 'View' }}
            </button>
        </div>

        <div v-if="opened">
            <div class="gateway-toolbar">
                <select
                    v-if="queue"
                    v-model="environment"
                    aria-label="Gateway environment"
                >
                    <option v-if="!liveScope" value="sandbox">Sandbox</option>
                    <option value="live">Live</option>
                </select>

                <button
                    type="button"
                    :disabled="loading"
                    @click="load"
                >
                    Refresh
                </button>
            </div>

            <p v-if="loading" role="status">
                Loading gateway information...
            </p>

            <p v-else-if="error" role="alert">
                {{ error }}
            </p>

            <p v-if="recoveryMessage" role="status">
                {{ recoveryMessage }}
            </p>

            <template v-else-if="result">
                <template v-if="queue">
                    <p>
                        Showing up to
                        {{ result.limitPerCategory }}
                        records per category.
                    </p>

                    <h4>Payment evidence</h4>

                    <p v-if="!result.payments.length">
                        No pending payment evidence.
                    </p>

                    <article
                        v-for="item in result.payments"
                        :key="item.id"
                        class="evidence"
                    >
                        <strong>
                            {{ item.merchant_invoice_ref }}
                        </strong>

                        <p>
                            {{ item.currency }}
                            {{ item.signed_amount }}
                        </p>

                        <p>
                            Provider order:
                            {{ item.provider_order_id }}
                        </p>

                        <p>
                            Transaction:
                            {{ item.provider_transaction_id }}
                        </p>

                        <p>
                            Provider status code:
                            {{ item.signed_status_code }}
                        </p>

                        <p>{{ label(item.status) }}</p>

                        <div>
                            <strong>Recorded discrepancies</strong>

                            <ul v-if="item.reconciliationReasons.length">
                                <li
                                    v-for="reason in item.reconciliationReasons"
                                    :key="reason"
                                >
                                    {{ label(reason) }}
                                </li>
                            </ul>

                            <p v-else>
                                No discrepancy reason recorded yet.
                                Evidence still requires review.
                            </p>
                        </div>

                        <small>{{ item.created_at }}</small>

                        <button
                            v-if="!liveScope && hasPermission('payments.update') && item.provider === 'payable' && item.environment === 'sandbox' && item.status === 'needs_reconciliation' && !item.reconciliationReasons.length && /^[a-f0-9]{64}$/.test(item.event_digest || '')"
                            type="button"
                            :disabled="Boolean(recovering) || loading"
                            @click="recover(item)"
                        >
                            {{ recovering === item.event_digest
                                ? 'Reprocessing...'
                                : 'Reprocess verified evidence' }}
                        </button>
                    </article>

                    <h4>Refund evidence</h4>

                    <p v-if="!result.refunds.length">
                        No pending refund evidence.
                    </p>

                    <article
                        v-for="item in result.refunds"
                        :key="item.id"
                        class="evidence"
                    >
                        <strong>
                            {{ item.provider_refund_transaction_id }}
                        </strong>

                        <p>
                            Provider order:
                            {{ item.provider_order_id }}
                        </p>

                        <p>{{ label(item.status) }}</p>

                        <div>
                            <strong>Recorded discrepancies</strong>

                            <ul v-if="item.reconciliationReasons.length">
                                <li
                                    v-for="reason in item.reconciliationReasons"
                                    :key="reason"
                                >
                                    {{ label(reason) }}
                                </li>
                            </ul>

                            <p v-else>
                                No discrepancy reason recorded yet.
                                Evidence still requires review.
                            </p>
                        </div>

                        <small>{{ item.created_at }}</small>
                    </article>

                    <p>
                        Evidence does not independently
                        authorize settlement or refunds.
                    </p>
                </template>

                <template v-else>
                    <dl class="gateway-fields">
                        <dt>Provider</dt>
                        <dd>{{ result.provider || '-' }}</dd>

                        <dt>Environment</dt>
                        <dd>{{ label(result.environment) }}</dd>

                        <dt>Gateway status</dt>
                        <dd>{{ label(result.gatewayStatus) }}</dd>

                        <dt>Payment status</dt>
                        <dd>{{ label(result.paymentStatus) }}</dd>

                        <dt>Order payment status</dt>
                        <dd>
                            {{ label(result.orderPaymentStatus) }}
                        </dd>

                        <dt>Merchant invoice</dt>
                        <dd>
                            {{ result.merchantInvoiceRef || '-' }}
                        </dd>

                        <dt>Provider order</dt>
                        <dd>
                            {{ result.providerOrderId || '-' }}
                        </dd>

                        <dt>Provider transaction</dt>
                        <dd>
                            {{ result.providerTransactionId || '-' }}
                        </dd>
                    </dl>

                    <p
                        v-if="result.reconciliationRequired"
                        class="review-warning"
                    >
                        Reconciliation required. Do not
                        manually confirm this transaction.
                    </p>

                    <template v-if="result.refundBalance">
                        <h4>Refund balance</h4>

                        <dl class="gateway-fields">
                            <dt>Original amount</dt>
                            <dd>
                                LKR
                                {{ result.refundBalance.originalAmount }}
                            </dd>

                            <dt>Completed refunds</dt>
                            <dd>
                                LKR
                                {{ result.refundBalance.completedAmount }}
                            </dd>

                            <dt>Reserved refunds</dt>
                            <dd>
                                LKR
                                {{ result.refundBalance.reservedAmount }}
                            </dd>

                            <dt>Unreserved balance</dt>
                            <dd>
                                LKR
                                {{ result.refundBalance.availableAmount }}
                            </dd>
                        </dl>
                    </template>

                    <p v-else>
                        A verified refund balance is unavailable.
                    </p>

                    <p>
                        Refund reservation and execution
                        are disabled.
                    </p>
                </template>
            </template>
        </div>
    </section>
</template>

<style scoped>
.gateway-review {
    margin: 18px 0;
    padding: 18px;
    border: 1px solid var(--color-border, #e5e7eb);
    border-radius: 10px;
    background: var(--color-surface, #fff);
    overflow-wrap: anywhere;
}

.gateway-heading,
.gateway-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
}

.gateway-toolbar {
    margin: 16px 0;
}

h3, h4 {
    margin: 8px 0;
}

p, small {
    font-size: 0.875rem;
    line-height: 1.5;
}

button, select {
    padding: 8px 12px;
    border: 1px solid var(--color-border, #ddd);
    border-radius: 6px;
    background: var(--color-surface, #fff);
    color: inherit;
}

button {
    cursor: pointer;
}

button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

.gateway-fields {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 12px;
    font-size: 0.875rem;
}

.gateway-fields dd {
    margin: 0;
    font-weight: 600;
}

.evidence {
    padding: 12px;
    margin: 10px 0;
    border: 1px solid var(--color-border, #ddd);
    border-radius: 8px;
}

.review-warning {
    padding: 12px;
    background: var(--color-warning-bg, #fff4db);
    color: var(--color-warning, #854d0e);
    border-radius: 6px;
}

@media (max-width: 480px) {
    .gateway-fields {
        grid-template-columns: 1fr;
    }
}
</style>
