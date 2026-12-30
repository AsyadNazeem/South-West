<script setup>
const reviewActions = ['acknowledged', 'investigating', 'escalated', 'review_complete',
  'case_claimed', 'case_released', 'investigation_note']
const reviewReasons = ['evidence_reviewed', 'provider_clarification_needed', 'finance_review_needed', 'observation_recorded']

defineProps(['review', 'reviewError', 'reviewSaving', 'label'])
defineEmits(['confirm', 'cancel'])
</script>

<template>
<div v-if="review" class="panel detail">
      <h2>Manage reconciliation case</h2>
      <p>Case {{ review.id }}. Claim or release ownership, record a structured investigation note, or confirm a review decision. The payment and reservation keep their current financial state.</p>
      <form @submit.prevent="$emit('confirm')">
        <label>Decision <select v-model="review.action"><option v-for="action in reviewActions" :key="action" :value="action">{{ label(action) }}</option></select></label>
        <label>Reason <select v-model="review.reason" aria-label="Reason"><option v-for="reason in reviewReasons" :key="reason" :value="reason">{{ label(reason) }}</option></select></label>
        <p v-if="reviewError" role="alert">{{ reviewError }}</p>
        <div class="buttons"><button class="primary" type="submit" :disabled="reviewSaving">Confirm review</button><button :disabled="reviewSaving" type="button" @click="$emit('cancel')">Cancel</button></div>
      </form>
    </div>
</template>
