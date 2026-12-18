<script setup>
import { computed } from 'vue'
import ComboOfferImage from './ComboOfferImage.vue'
import { comboComparison, comboPrice } from '@/utils/comboCatalogue'

const props = defineProps({ offer: { type: Object, required: true } })
const comparison = computed(() => comboComparison(props.offer))
const price = computed(() => comboPrice(props.offer))

const detailLink = computed(() => ({
  name: 'combo-detail',
  params: { slug: props.offer.slug }
}))

// Availability chip next to the price ("In stock" / "Only 3 left"), same as the product card
const stockChip = computed(() => {
  if (!props.offer.available) return null

  const raw = props.offer.available_quantity
  const quantity = raw === undefined || raw === null || raw === '' ? null : Number(raw)

  if (quantity !== null && quantity > 0 && quantity <= 5) {
    return { tone: 'low', text: `Only ${quantity} left` }
  }

  return { tone: 'ok', text: 'In stock' }
})
</script>

<template>
  <article class="combo-card" :class="{ 'is-out': !offer.available }">
    <div class="image-wrap">
      <RouterLink
        :to="detailLink"
        class="image-link"
        :aria-label="'View Combo: ' + offer.name"
      >
        <ComboOfferImage :image="offer.cover_image" :name="offer.name" size="card" />
      </RouterLink>

      <span class="tag combo">Combo</span>
      <span v-if="!offer.available" class="tag out">Out of stock</span>

      <!-- Circle button, bottom right of the image (same spot as the product card actions) -->
      <div class="card-actions">
        <RouterLink
          :to="detailLink"
          class="card-action-btn"
          title="View combo"
          aria-hidden="true"
          tabindex="-1"
        >
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M5 12h14m-6-6 6 6-6 6"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </RouterLink>
      </div>
    </div>

    <RouterLink :to="detailLink" class="card-link">
      <div class="body">
        <p class="brand">{{ offer.product_count }} included products</p>
        <h3 class="name">{{ offer.name }}</h3>

        <p v-if="offer.requires_configuration" class="note">
          Variant selection required
        </p>

        <div class="price-row">
          <div class="price-block">
            <span class="price-label">Combo Price</span>

            <div class="price-line">
              <span class="price">{{ price }}</span>
              <s v-if="comparison" class="old-price">{{ comparison.reference }}</s>
            </div>

            <span v-if="comparison" class="save">{{ comparison.savings }}</span>
          </div>

          <span v-if="stockChip" class="stock-chip" :class="stockChip.tone">
            <span class="dot" aria-hidden="true"></span>
            {{ stockChip.text }}
          </span>
        </div>
      </div>
    </RouterLink>
  </article>
</template>

<style scoped>
.combo-card {
  position: relative;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--color-border-soft);
  border-radius: 14px;
  background: var(--color-surface);
  color: var(--color-text);
  transition:
    border-color var(--transition-fast),
    box-shadow var(--transition-fast),
    transform var(--transition-fast);
}

/* Hover effects only on devices that can hover */
@media (hover: hover) {
  .combo-card:hover {
    border-color: var(--color-border);
    box-shadow: 0 10px 28px rgb(0 0 0 / 9%);
    transform: translateY(-2px);
  }

  .combo-card:hover .image-link :deep(img) {
    transform: scale(1.04);
  }

  .card-link:hover .name {
    color: var(--color-primary);
  }
}

/* ---------- Image ---------- */
.image-wrap {
  position: relative;
  aspect-ratio: 1 / 1;
  margin: 6px 6px 0;
  overflow: hidden;
  border-radius: 10px;
  background: var(--color-surface-muted);
}

.image-link {
  position: absolute;
  inset: 0;
  z-index: 0;
  display: grid;
  place-items: center;
  padding: 0;
}

/* Make the shared combo image fill the tile like a product photo */
.combo-card .image-link :deep(.combo-image) {
  width: 100%;
  height: 100%;
  margin: 0;
  border: 0;
  border-radius: 0;
  aspect-ratio: auto;
  background: transparent;
}

.combo-card .image-link :deep(img) {
  display: block;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  object-fit: contain;
  /* White photos blend into the tile background */
  mix-blend-mode: multiply;
  transition: transform var(--transition-base);
}

.combo-card.is-out .image-link :deep(img) {
  opacity: 0.55;
}

/* ---------- Tags ---------- */
.tag {
  position: absolute;
  top: var(--space-2);
  z-index: 2;
  padding: 3px 9px;
  border-radius: var(--radius-pill);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
}

.tag.combo {
  left: var(--space-2);
  background: var(--color-accent, #e0bd70);
  color: var(--color-on-accent, #30250d);
  border: 1px solid color-mix(in srgb, var(--color-accent-deep, var(--color-accent, #b38b39)) 55%, transparent);
  font-size: 10px;
  font-weight: var(--font-weight-bold);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.tag.out {
  right: var(--space-2);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text-muted);
}

/* ---------- Circle button (bottom right) ---------- */
.card-actions {
  position: absolute;
  right: var(--space-2);
  bottom: var(--space-2);
  z-index: 3;
  display: flex;
}

.card-action-btn {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--color-border-soft);
  border-radius: 50%;
  background: var(--color-surface);
  color: var(--color-primary);
  box-shadow: 0 2px 8px rgb(0 0 0 / 14%);
  text-decoration: none;
  transition:
    background var(--transition-fast),
    color var(--transition-fast),
    border-color var(--transition-fast),
    transform var(--transition-fast);
}

.card-action-btn svg {
  width: 18px;
  height: 18px;
}

.card-action-btn:hover {
  border-color: var(--color-primary);
  background: var(--color-primary);
  color: var(--color-on-primary);
}

.card-action-btn:active {
  transform: scale(0.92);
}

/* Mouse users: the button appears while hovering the image.
   Touch screens have no hover, so there it stays visible. */
@media (hover: hover) and (pointer: fine) {
  .card-actions {
    opacity: 0;
    transform: translateY(8px);
    pointer-events: none;
    transition: opacity var(--transition-fast), transform var(--transition-fast);
  }

  .image-wrap:hover .card-actions,
  .image-wrap:focus-within .card-actions {
    opacity: 1;
    transform: translateY(0);
    pointer-events: auto;
  }
}

@media (pointer: coarse) {
  .card-action-btn {
    width: 40px;
    height: 40px;
  }
}

/* ---------- Body ---------- */
.card-link {
  display: flex;
  flex: 1;
  min-width: 0;
  color: inherit;
  text-decoration: none;
}

.card-link:focus-visible,
.image-link:focus-visible {
  outline: 2px solid var(--color-focus-outline);
  outline-offset: -2px;
}

.body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  min-width: 0;
  padding: 12px;
}

/* Small pill, same spot and style as the brand on a product */
.brand {
  align-self: flex-start;
  max-width: 100%;
  margin: 0;
  padding: 2px 9px;
  overflow: hidden;
  border-radius: var(--radius-pill);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-medium);
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.name {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  overflow-wrap: anywhere;
  color: var(--color-text);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  line-height: 1.35;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  transition: color var(--transition-fast);
}

.note {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  line-height: 1.4;
}

.note::before {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-accent-deep, var(--color-accent));
  content: '';
}

/* ---------- Price row ---------- */
.price-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-2);
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px dashed var(--color-border);
}

.price-block {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.price-label {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-medium);
  line-height: 1.3;
}

.price-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 var(--space-2);
}

.price {
  color: var(--color-primary);
  font-size: var(--font-size-md);
  font-weight: var(--font-weight-bold);
  line-height: 1.25;
}

.old-price {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.save {
  color: var(--color-success);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-semibold);
  line-height: 1.3;
}

/* Availability chip */
.stock-chip {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--radius-pill);
  font-size: 11px;
  font-weight: var(--font-weight-semibold);
  line-height: 1.4;
  white-space: nowrap;
}

.stock-chip .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.stock-chip.ok {
  background: var(--color-success-bg);
  color: var(--color-success);
}

.stock-chip.low {
  background: #fef3c7;
  color: #b45309;
}

/* Touch-device image rendering compatibility */
@media (hover: none) and (pointer: coarse) {
  .combo-card .image-link :deep(img) {
    mix-blend-mode: normal;
  }
}

/* ---------- Phones ---------- */
@media (max-width: 420px) {
  .combo-card {
    border-radius: 12px;
  }

  .image-wrap {
    margin: 4px 4px 0;
    border-radius: 9px;
  }

  .tag {
    padding: 1px 6px;
    font-size: 10px;
  }

  .body {
    gap: 5px;
    padding: 10px;
  }

  .name {
    font-size: var(--font-size-xs);
  }

  .price {
    font-size: var(--font-size-sm);
  }

  /* Narrow cards: keep only the urgent "Only N left" chip */
  .stock-chip.ok {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .combo-card,
  .combo-card .image-link :deep(img),
  .card-actions,
  .card-action-btn {
    transition: none;
  }

  .combo-card:hover {
    transform: none;
  }
}
</style>