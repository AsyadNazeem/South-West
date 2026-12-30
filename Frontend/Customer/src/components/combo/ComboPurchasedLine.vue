<script setup>
import DOMPurify from 'dompurify'

function safeDescription(value) {
  return DOMPurify.sanitize(String(value || ''), {
    ALLOWED_TAGS: ['p', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'br', 'span', 'div', 'h3', 'h4'],
    ALLOWED_ATTR: []
  })
}

import { formatComboAmount } from '@/utils/comboCatalogue'
import { normalizeAttributes } from '@/utils/variantSelection'
defineProps({ line: { type: Object, required: true }, summary: Boolean })
</script>

<template>
  <div class="purchase">
    <img v-if="line.cover_image" :src="line.cover_image" alt="" loading="lazy" class="cover" />
    <span v-else class="cover fallback" aria-hidden="true">SW</span>
    <div>
      <strong>{{ line.item.item_name }}</strong>
      <p>Combo · {{ line.quantity }} purchased · {{ line.components.length }} included products</p>
      <p>{{ formatComboAmount(line.unit_price) }} each · {{ formatComboAmount(line.line_total) }} total</p>
      <details v-if="!summary">
        <summary>Included products · {{ line.item.item_code }}</summary>
        <ul>
          <li v-for="(component, index) in line.components" :key="index">
            <strong>{{ component.name }}</strong> × {{ component.quantity }} · {{ component.variant_name }}
            <span v-for="(value, name) in normalizeAttributes(component.attributes)" :key="name"> · {{ name }} {{ value }}</span>
            <p v-if="component.warranty">{{ component.warranty.name }} · {{ component.warranty.duration_value }} {{ component.warranty.duration_unit }}</p>
            <details v-if="component.description" class="product-specifications">
              <summary>Product specifications</summary>
              <div class="rich-description" v-html="safeDescription(component.description)"></div>
            </details>
          </li>
        </ul>
      </details>
    </div>
  </div>
</template>

<style scoped>
.purchase { display: grid; grid-template-columns: 3.5rem minmax(0, 1fr); gap: .7rem; overflow-wrap: anywhere; }
.cover { width: 3.5rem; aspect-ratio: 1; object-fit: contain; border-radius: 8px; background: #edf2f8; }
.fallback { display: grid; place-items: center; color: #253f5d; }
p { margin: .25rem 0; }
summary { cursor: pointer; }
ul { margin: .4rem 0; padding-inline-start: 1rem; }

.rich-description {
  font-size: .85rem;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.rich-description :deep(p) {
  margin: .35rem 0;
}
.rich-description :deep(ul),
.rich-description :deep(ol) {
  padding-inline-start: 1.2rem;
  margin: .4rem 0;
}
.product-specifications {
  margin: .4rem 0 .7rem;
}
.product-specifications summary {
  font-size: .85rem;
  font-weight: 500;
  cursor: pointer;
}
</style>
