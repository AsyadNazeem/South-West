<script setup>
import DOMPurify from 'dompurify'

function safeDescription(value) {
  return DOMPurify.sanitize(String(value || ''), {
    ALLOWED_TAGS: ['p', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'br', 'span', 'div', 'h3', 'h4'],
    ALLOWED_ATTR: []
  })
}

import { computed } from 'vue'
import ComboOfferImage from './ComboOfferImage.vue'
import { normalizeAttributes, isColorKey, variantColors } from '@/utils/variantSelection'

const props = defineProps({
  component: { type: Object, required: true },
  variant: Object,
  summary: Boolean
})

const attributes = computed(() => Object.entries(normalizeAttributes(props.variant?.attributes))
  .filter(([key, value]) => !isColorKey(key) && ['string', 'number', 'boolean'].includes(typeof value)))
const colors = computed(() => variantColors(props.variant).map(color => color.name).join(', '))
</script>

<template>
  <div class="component-info">
    <ComboOfferImage product :image="variant?.image || component.image" :name="variant?.image ? variant.variant_name : component.name" />
    <div>
      <h3>{{ component.name }}</h3>
      <p v-if="variant">{{ variant.variant_name }}</p>
      <dl v-if="colors || attributes.length" class="selected-attributes">
        <div v-if="colors"><dt>Colour</dt><dd>{{ colors }}</dd></div>
        <div v-for="[name, value] in attributes" :key="name"><dt>{{ name }}</dt><dd>{{ value }}</dd></div>
      </dl>
      <div v-if="!summary && component.description" class="rich-description" v-html="safeDescription(component.description)"></div>
      <p v-if="component.warranty">Warranty {{ component.warranty.name }}</p>
      <details v-if="component.specifications.length">
        <summary>Specifications</summary>
        <dl class="selected-attributes">
          <div v-for="spec in component.specifications" :key="spec.name"><dt>{{ spec.name }}</dt><dd>{{ spec.value }}</dd></div>
        </dl>
      </details>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.component-info { display: grid; grid-template-columns: minmax(5rem, 26%) minmax(0, 1fr); gap: 1rem; align-items: start; }
h3 { margin: 0; }
p { margin: .3rem 0; }
.description { white-space: pre-line; }
.selected-attributes { margin: .4rem 0; font-size: .9rem; }
.selected-attributes div { display: flex; flex-wrap: wrap; column-gap: .4rem; }
dt { font-weight: 600; }
dd { margin: 0; }
summary { cursor: pointer; }

/* SOUTH WEST COMBO THEME */

.component-info {
    color: var(--color-text);
}
.component-info h3 {
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
}
.component-info p,
.selected-attributes {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
}
.component-info summary {
    color: var(--color-primary);
    font-weight: var(--font-weight-semibold);
}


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
