<script setup>
defineProps([
  'section', 'result', 'columns', 'page',
  'canReview', 'label', 'display'
])
defineEmits(['inspect', 'review', 'change-page'])

function badgeClass(key, value) {
  if (!['paymentStatus', 'attemptStatus', 'refundStatus',
        'notificationStatus', 'reviewStatus',
        'reservationState'].includes(key) || !value) return ''

  // Colors describe the recorded state, not provider finality.
  const positive = ['paid', 'confirmed', 'completed', 'sent']
  const warning = ['pending', 'unknown', 'awaiting_payment',
    'retry_scheduled', 'acceptance_unknown', 'reserved',
    'investigating', 'partially_paid']
  const danger = ['failed', 'exhausted', 'recipient_rejected']

  const tone = positive.includes(value) ? 'success'
    : warning.includes(value) ? 'warning'
    : danger.includes(value) ? 'danger' : 'neutral'

  return ['gateway-status-badge', tone]
}
</script>

<template>
<div class="panel table-panel">
        <p v-if="!result.rows?.length" class="empty-state" role="status">No records match these filters.</p>
        <div v-else class="table-scroll">
          <table>
            <thead><tr><th>Actions</th><th v-for="key in columns" :key="key">{{ label(key) }}</th></tr></thead>
            <tbody>
              <tr v-for="(row, index) in result.rows" :key="row.id ?? row.attemptId ?? row.paymentId ?? index">
                <td>
                  <div class="row-actions">
                    <button v-if="row.paymentId" type="button" @click="$emit('inspect', row)">Inspect</button>
                    <button v-if="section === 'reconciliation' && canReview" type="button" @click="$emit('review', row)">Record review</button>
                  </div>
                </td>
                <td v-for="key in columns" :key="key"><span
                  :class="badgeClass(key, row[key])"
                >{{ display(key, row[key]) }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="pagination" aria-label="Gateway result pages">
          <button type="button" :disabled="page <= 1" @click="$emit('change-page', page - 1)">Previous</button>
          <span>Page {{ page }}</span>
          <button type="button" :disabled="!result.hasMore" @click="$emit('change-page', page + 1)">Next</button>
        </div>
      </div>
</template>
