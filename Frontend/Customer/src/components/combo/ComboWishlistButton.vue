<script setup>
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { savedCombos, toggleSavedCombo } from '@/services/comboWishlist'

defineOptions({ inheritAttrs: false })
const props = defineProps({ offer: { type: Object, required: true }, detail: Boolean })
const selected = computed(() => savedCombos.value.some(entry => entry.slug === props.offer.slug))
const label = computed(() => selected.value ? 'Remove from wishlist' : 'Add to wishlist')
const error = ref(false)
const route = useRoute()
const router = useRouter()

function toggle() {
  if (!sessionStorage.getItem('customerToken')) {
    router.push({ path: '/login', query: { redirect: route.fullPath } })
    return
  }
  error.value = !toggleSavedCombo(props.offer)
}
</script>

<template>
  <button v-bind="$attrs" class="product-action-btn wishlist-btn" :class="{ active: selected, 'detail-heart': detail }" type="button" :aria-label="label + ': ' + offer.name" :title="label" :aria-pressed="selected"
    @click.stop.prevent="toggle">
    <svg v-if="detail" viewBox="0 0 24 24" :fill="selected ? 'currentColor' : 'none'" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"
        stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
    </svg>
    <svg v-else viewBox="0 0 24 24" :fill="selected ? 'currentColor' : 'none'" aria-hidden="true">
      <path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2Z"
        stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
    </svg>
  </button>
  <span v-if="error" class="wishlist-error" role="status">Could not update wishlist.</span>
</template>

<style scoped>
.product-action-btn.detail-heart {
  flex: 0 0 auto;
  width: 46px;
  height: 46px;
  color: #697386;
  box-shadow: none;
}
.product-action-btn.detail-heart svg { width: 24px; height: 24px; }
.product-action-btn.detail-heart:hover { color: #e53950; border-color: #e53950; background: var(--color-surface); }
.product-action-btn.detail-heart.active { color: #e53950; border-color: #e53950; background: #fff1f2; }
@media (max-width: 650px) {
  .product-action-btn.detail-heart { width: 42px; height: 42px; }
}
.wishlist-error {
  position: absolute;
  bottom: 100%;
  right: 0;
  width: max-content;
  max-width: 150px;
  padding: 4px 6px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 12px;
}
</style>

<style scoped src="@/assets/styles/product-card-actions.css"></style>
