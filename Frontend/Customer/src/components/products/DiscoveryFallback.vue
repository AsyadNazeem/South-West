<script setup>
import { computed } from 'vue'

const props = defineProps({ snapshot: { type: Object, required: true }, retry: Boolean, showHeading: Boolean })
defineEmits(['retry'])
const groups = computed(() => {
  const result = new Map()
  for (const link of props.snapshot.links) {
    if (!result.has(link.group)) result.set(link.group, [])
    result.get(link.group).push(link)
  }
  return result
})
</script>

<template>
  <section class="discovery-fallback">
    <template v-if="showHeading">
      <h1>{{ snapshot.heading }}</h1>
      <p>{{ snapshot.description }}</p>
    </template>
    <p v-if="retry" role="status">
      Current catalogue information is temporarily unavailable. You can still browse these links.
      <button type="button" @click="$emit('retry')">Retry</button>
    </p>
    <nav v-for="[group, links] in groups" :key="group" :aria-label="group">
      <ul>
        <li v-for="(link, i) in links" :key="i">
          <a :href="link.href" :rel="link.rel" :aria-current="link.current">{{ link.label }}</a>
        </li>
      </ul>
    </nav>
  </section>
</template>

<style scoped>
.discovery-fallback ul {
  display: flex;
  flex-wrap: wrap;
  column-gap: 1.5rem;
  row-gap: .5rem;
  padding-inline-start: 1.25rem;
}
</style>
