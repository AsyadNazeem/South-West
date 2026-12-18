<script setup>
import { computed, ref, watch } from 'vue'
import { getResponsiveImageUrl } from '@/utils/mediaUrl'
import { comboImageUrl } from '@/services/comboCatalogue'

const props = defineProps({
  image: Object,
  name: { type: String, required: true },
  size: String,
  product: Boolean
})

const source = computed(() => props.product ? getResponsiveImageUrl(props.image) : comboImageUrl(props.image, props.size))
const failed = ref(false)
watch(source, () => { failed.value = false })
</script>

<template>
  <div class="combo-image">
    <img v-if="source && !failed" :key="source" :src="source" :alt="image.alt_text || name"
      loading="lazy" decoding="async" @error="failed = true" />
    <span v-else role="img" :aria-label="name + ' image unavailable'">{{ name.charAt(0).toUpperCase() }}</span>
  </div>
</template>

<style scoped>
.combo-image { display: grid; place-items: center; overflow: hidden; aspect-ratio: 1; background: var(--color-surface-muted); color: var(--color-text-muted); }
img { display: block; width: 100%; height: 100%; object-fit: contain; }
span { font-weight: 700; font-size: 2rem; }

/* SOUTH WEST COMBO THEME */

.combo-image {
    background: var(--color-surface-muted);
    color: var(--color-primary);
    border-radius: var(--radius-md);
}
img {
    object-fit: contain;
}

</style>
