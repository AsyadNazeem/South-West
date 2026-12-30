<script setup>
import ComboOfferImage from './ComboOfferImage.vue'
import { normalizeAttributes, isColorKey, variantColors } from '@/utils/variantSelection'
import { formatComboAmount } from '@/utils/comboCatalogue'

defineProps({
  line: { type: Object, required: true },
  busy: Boolean,
  guest: Boolean
})
defineEmits(['quantity', 'remove'])

function attributes(component) {
  const main = Object.entries(normalizeAttributes(component.attributes))
    .filter(([key, value]) => !isColorKey(key) && ['string', 'number', 'boolean'].includes(typeof value))
    .map(([key, value]) => key + ' ' + value)
  return [...main, ...variantColors(component).map(color => color.name)].join(' · ')
}
</script>

<template>
  <li class="combo-line" :class="{ 'is-busy': busy }">
    <RouterLink
      class="line-image"
      :to="{ name: 'combo-detail', params: { slug: line.slug } }"
      :aria-label="`View ${line.name}`"
    >
      <ComboOfferImage :image="line.cover_image" :name="line.name" size="card" />
    </RouterLink>

    <div class="line-main">
      <p class="line-label">
        <span class="combo-tag">Combo offer</span>
        <span class="product-count">{{ line.product_count }} included products</span>
      </p>

      <h3 class="line-name">
        <RouterLink
          class="item-name"
          :to="{ name: 'combo-detail', params: { slug: line.slug } }"
        >
          {{ line.name }}
        </RouterLink>
      </h3>

      <ul v-if="line.components?.length" class="selections" aria-label="Included products">
        <li
          v-for="(component, index) in line.components"
          :key="index"
          class="variant-detail"
        >
          <strong>{{ component.name }}</strong> · {{ component.variant_name }}
          <span v-if="attributes(component)"> · {{ attributes(component) }}</span>
          <span v-if="Number(component.price_addition) > 0"> · + {{ formatComboAmount(component.price_addition) }}</span>
        </li>
      </ul>

      <p v-if="line.previous_unit_price" class="line-message">
        Price changed from {{ formatComboAmount(line.previous_unit_price) }} per combo.
      </p>
      <p v-if="line.issue" class="line-message">{{ line.issue }}</p>
      <p v-else class="line-status">Available together</p>

      <div class="unit-price">
        <strong class="regular-price">{{ formatComboAmount(line.unit_price) }}</strong>
        <span> each</span>
      </div>

      <div class="line-actions">
        <RouterLink
          v-if="line.editable"
          class="edit-link"
          :to="{ name: 'combo-detail', params: { slug: line.slug }, query: { edit: line.key, ...(guest ? { guest: '1' } : {}) } }"
        >
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3Z M13.5 6.5l3 3"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          Edit configuration
        </RouterLink>

        <button
          type="button"
          class="remove-button"
          :disabled="busy"
          :aria-label="'Remove ' + line.name"
          @click="$emit('remove')"
        >
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          Remove
        </button>
      </div>
    </div>

    <div class="line-quantity">
      <div class="quantity-control">
        <button
          type="button"
          :disabled="busy || line.quantity <= 1"
          :aria-label="'Decrease quantity of ' + line.name"
          @click="$emit('quantity', line.quantity - 1)"
        >−</button>

        <span aria-live="polite" :aria-label="'Quantity ' + line.quantity">{{ line.quantity }}</span>

        <button
          type="button"
          :disabled="busy || !line.available || line.quantity >= 999"
          :aria-label="'Increase quantity of ' + line.name"
          @click="$emit('quantity', line.quantity + 1)"
        >+</button>
      </div>

      <div class="line-price">
        <strong class="line-total">{{ formatComboAmount(line.line_total) }}</strong>
      </div>
    </div>
  </li>
</template>

<style scoped>
/* Same row layout as a normal cart item */
.combo-line {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr) auto;
  gap: var(--space-5);
  align-items: center;
  padding: var(--space-5) 0;
  border-bottom: 1px solid var(--color-border-soft);
  color: var(--color-text);
  transition: opacity var(--transition-fast);
}

.combo-line:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}

/* Updating or removing: dimmed and not clickable */
.combo-line.is-busy {
  opacity: 0.55;
  pointer-events: none;
}

/* ---------- Image tile ---------- */
.line-image {
  position: relative;
  display: grid;
  place-items: center;
  width: 112px;
  height: 112px;
  padding: var(--space-2);
  overflow: hidden;
  border: 1px solid var(--color-border-soft);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
  color: inherit;
  text-decoration: none;
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
}

/* No second tint inside the image tile */
.line-image :deep(*) {
  background-color: transparent;
  box-shadow: none;
}

.line-image > *,
.line-image :deep(img) {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  mix-blend-mode: multiply;
  transition: transform var(--transition-base);
}

@media (hover: hover) {
  .line-image:hover {
    border-color: var(--color-border);
    box-shadow: var(--shadow-sm);
  }

  .line-image:hover > *,
  .line-image:hover :deep(img) {
    transform: scale(1.05);
  }
}

/* ---------- Info ---------- */
.line-main {
  min-width: 0;
}

.line-label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin: 0 0 var(--space-1);
}

.combo-tag {
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-text);
  font-size: 11px;
  font-weight: var(--font-weight-bold);
  letter-spacing: 0.06em;
  line-height: 1.5;
  text-transform: uppercase;
}

.product-count {
  color: var(--color-text-muted);
  font-size: 11px;
}

.line-name {
  margin: 0;
  font: inherit;
}

.item-name {
  display: block;
  color: var(--color-text);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  line-height: 1.5;
  text-decoration: none;
  overflow-wrap: anywhere;
  transition: color var(--transition-fast);
}

.item-name:hover {
  color: var(--color-primary);
}

.selections {
  display: grid;
  gap: 4px;
  margin: var(--space-2) 0 0;
  padding: 0;
  list-style: none;
}

.variant-detail {
  position: relative;
  padding: 0 0 0 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.variant-detail::before {
  position: absolute;
  top: 0.6em;
  left: 0;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--color-text-muted);
  content: '';
}

.variant-detail strong {
  color: var(--color-text);
  font-weight: var(--font-weight-semibold);
}
.line-message {
  margin: var(--space-2) 0 0;
  padding: var(--space-2) var(--space-3);
  border: 1px solid color-mix(in srgb, var(--color-danger) 30%, transparent);
  border-radius: var(--radius-sm);
  background: var(--color-danger-bg);
  color: var(--color-danger);
  font-size: var(--font-size-xs);
  line-height: 1.5;
}

.line-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: var(--space-2) 0 0;
  color: #16845b;
  font-size: 11px;
  font-weight: var(--font-weight-semibold);
}

.line-status::before {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  content: '';
}

.unit-price {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px var(--space-2);
  margin: var(--space-3) 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.regular-price {
  color: var(--color-text);
  font-weight: var(--font-weight-semibold);
}

/* ---------- Edit and remove (text actions) ---------- */
.line-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-4);
}

.edit-link,
.remove-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  font: inherit;
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  text-decoration: none;
  transition: color var(--transition-fast);
}

.edit-link svg,
.remove-button svg {
  width: 15px;
  height: 15px;
}

.edit-link:hover {
  color: var(--color-primary);
}

.remove-button:hover {
  color: var(--color-danger);
}

.remove-button:disabled {
  opacity: 0.5;
  cursor: wait;
}

/* ---------- Quantity and line total ---------- */
.line-quantity {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-4);
}

.quantity-control {
  display: flex;
  align-items: center;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
}

.quantity-control button {
  width: 38px;
  height: 38px;
  border: 0;
  background: var(--color-surface-muted);
  color: var(--color-text);
  cursor: pointer;
  font-size: 18px;
  transition: background var(--transition-fast), color var(--transition-fast);
}

.quantity-control button:hover:not(:disabled) {
  background: var(--color-primary);
  color: var(--color-on-primary);
}

.quantity-control button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.quantity-control span {
  min-width: 40px;
  text-align: center;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
}

.line-price {
  display: grid;
  justify-items: end;
  gap: 2px;
}

.line-total {
  color: var(--color-text);
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-bold);
  white-space: nowrap;
}

/* ---------- Focus ---------- */
.line-image:focus-visible,
.item-name:focus-visible,
.edit-link:focus-visible,
.remove-button:focus-visible,
.quantity-control button:focus-visible {
  outline: 2px solid var(--color-focus-outline);
  outline-offset: 2px;
}

/* ---------- Phones ---------- */
@media (max-width: 560px) {
  .combo-line {
    grid-template-columns: 88px minmax(0, 1fr);
    gap: var(--space-3);
    align-items: start;
  }

  .line-image {
    width: 88px;
    height: 88px;
  }

  .line-quantity {
    grid-column: 1 / -1;
    flex-direction: row;
    justify-content: space-between;
    align-items: center;
    padding-top: var(--space-3);
    border-top: 1px dashed var(--color-border-soft);
  }

  .line-total {
    font-size: var(--font-size-sm);
  }
}

/* ---------- Fold cover screens ---------- */
@media (max-width: 340px) {
  .combo-line {
    grid-template-columns: minmax(0, 1fr);
  }

  .line-image {
    width: 100%;
    height: 140px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .combo-line,
  .line-image,
  .line-image > *,
  .quantity-control button {
    transition: none;
  }
}
</style>