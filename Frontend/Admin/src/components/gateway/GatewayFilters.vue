<script setup>
defineProps([
  'section', 'filters', 'supportsBacklog',
  'refundStatuses', 'advanced', 'sectionFilters',
  'filterLabels', 'columns', 'label', 'display'
])
defineEmits(['apply', 'reset'])
</script>

<template>
<form class="filter-panel panel" @submit.prevent="$emit('apply')">
      <label v-if="supportsBacklog">View
        <select v-model="filters.mode" aria-label="View"><option value="backlog">All-age backlog</option><option value="history">Date-filtered history</option></select>
      </label>
      <template v-if="filters.mode !== 'backlog'">
        <label>From <input v-model="filters.from" type="date"></label>
        <label>Through <input v-model="filters.to" type="date"></label>
      </template>
      <template v-if="section === 'refunds'">
        <label>Exact reference
          <input v-model.trim="filters.reference" type="search"
            maxlength="100" placeholder="Order, payment or refund">
        </label>
        <label>Refund status
          <select v-model="filters.refundStatus">
            <option value="">All</option>
            <option v-for="value in refundStatuses" :key="value" :value="value">
              {{ display('refundStatus', value) }}
            </option>
          </select>
        </label>
      </template>
      <template v-else-if="advanced">
        <label>Exact reference <input v-model.trim="filters.reference" type="search" maxlength="100" placeholder="Order, payment or merchant"></label>
        <label v-for="(values, key) in sectionFilters" :key="key">{{ filterLabels[key] || label(key) }}
          <select v-model="filters[key]">
            <option value="">All</option>
            <option v-for="value in values" :key="value" :value="value">{{ display(key, value) }}</option>
          </select>
        </label>
      </template>
      <label v-if="columns.length">Sort
        <select v-model="filters.sort"><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select>
      </label>
      <div class="buttons"><button class="primary" type="submit">Apply filters</button><button type="button" @click="$emit('reset')">Reset</button></div>
    </form>
</template>
