<script setup>
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { addFixedComboToCart } from '@/services/comboCart'
import { metaComboItem, trackMetaCommerce } from '@/services/analytics'
import { ShoppingCart } from 'lucide-vue-next'
import ComboWishlistButton from './ComboWishlistButton.vue'
import ComboOfferImage from './ComboOfferImage.vue'
import { comboComparison, comboPrice } from '@/utils/comboCatalogue'

const props = defineProps({ offer: { type: Object, required: true }, unavailable: Boolean })
const comparison = computed(() => comboComparison(props.offer))
const price = computed(() => comboPrice(props.offer))

const detailLink = computed(() => ({
  name: 'combo-detail',
  params: { slug: props.offer.slug }
}))

const router = useRouter()
const adding = ref(false)
const cartMessage = ref('')

async function addToCart() {
  if (adding.value || props.unavailable || !props.offer.available) return
  const offer = props.offer
  cartMessage.value = ''
  adding.value = true
  try {
    const confirmed = await addFixedComboToCart(offer)
    if (!confirmed) {
      await router.push({ name: 'combo-detail', params: { slug: offer.slug } })
      return
    }
    cartMessage.value = 'Added to cart'
    trackMetaCommerce('AddToCart', [metaComboItem(offer, 1, confirmed.configured_price)])
  } catch (error) {
    cartMessage.value = error.response?.data?.message || 'Could not add this combo to cart.'
  } finally {
    adding.value = false
  }
}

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
  <article
    class="combo-card"
    :class="{ 'is-out': !offer.available, 'is-ended': unavailable, 'is-pair': Number(offer.product_count) === 2 }"
  >
    <div class="image-wrap">
      <component
        :is="unavailable ? 'div' : 'RouterLink'"
        :to="unavailable ? undefined : detailLink"
        class="image-link"
        :aria-label="'View Combo: ' + offer.name"
      >
        <ComboOfferImage :image="offer.cover_image" :name="offer.name" size="card" />
      </component>

      <span class="tag combo">Combo</span>
      <p v-if="cartMessage" class="cart-message" role="status">{{ cartMessage }}</p>
      <span v-if="unavailable || !offer.available" class="tag out">{{ unavailable ? 'Unavailable' : 'Out of stock' }}</span>

      <div class="card-actions">
        <ComboWishlistButton :offer="offer" />
        <button v-if="!unavailable && offer.available" type="button" class="card-action-btn"
          :disabled="adding" title="Add to cart" :aria-label="'Add to cart: ' + offer.name" @click="addToCart">
          <ShoppingCart aria-hidden="true" />
        </button>
      </div>
    </div>

    <component :is="unavailable ? 'div' : 'RouterLink'" :to="unavailable ? undefined : detailLink" class="card-link">
      <div class="body">
        <p v-if="offer.product_count" class="brand">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="m12 3 9 5-9 5-9-5 9-5Z M3 13l9 5 9-5"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <span>{{ offer.product_count }} included products</span>
        </p>
        <h3 class="name">{{ offer.name }}</h3>

        <p v-if="offer.requires_configuration" class="note">
          Variant selection required
        </p>

        <div v-if="!unavailable" class="price-row">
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
    </component>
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

/* Thin accent bar along the top edge. It paints over the border, so it adds no height. */
.combo-card::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 4;
  height: 3px;
  background: linear-gradient(90deg, var(--color-primary), var(--color-accent, var(--color-primary)));
  content: '';
  pointer-events: none;
}

.combo-card.is-out::before {
  background: var(--color-border);
}

/* Hover effects only on devices that can hover */
@media (hover: hover) {
  .combo-card:hover {
    border-color: color-mix(in srgb, var(--color-primary) 35%, var(--color-border));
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
  /* Soft glow behind the products instead of a flat tint */
  background: radial-gradient(
    120% 90% at 50% 35%,
    var(--color-surface) 0%,
    var(--color-surface-muted) 100%
  );
  box-shadow: inset 0 0 0 1px var(--color-border-soft);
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

/* "+" between the two products of a pair combo */
.combo-card.is-pair .image-wrap::after {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  margin: -15px 0 0 -15px;
  padding-bottom: 2px;
  box-sizing: border-box;
  border: 1px solid var(--color-border);
  border-radius: 50%;
  background: var(--color-surface);
  box-shadow: 0 2px 8px rgb(0 0 0 / 12%);
  color: var(--color-primary);
  font-size: 20px;
  font-weight: 700;
  line-height: 1;
  content: '+';
  pointer-events: none;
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
  box-shadow: 0 1px 3px rgb(0 0 0 / 14%);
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

.card-actions { gap: 6px; }
.is-ended .image-wrap, .is-ended .body { filter: grayscale(1); }
.is-ended .body { color: var(--color-text-muted); }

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
  cursor: pointer;
  transition:
    background var(--transition-fast),
    color var(--transition-fast),
    border-color var(--transition-fast),
    transform var(--transition-fast);
}

.cart-message { position: absolute; z-index: 4; inset-inline: 8px; bottom: 48px; margin: 0; padding: 4px 8px; border-radius: 6px; background: var(--color-surface); text-align: center; font-size: 12px; }
.card-action-btn:disabled { opacity: .55; cursor: wait; }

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

@media (hover: hover) and (pointer: fine) {
  .card-actions {
    opacity: 0;
    pointer-events: none;
  }

  .combo-card:hover .card-actions,
  .combo-card:focus-within .card-actions {
    opacity: 1;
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

/* Small pill with a layers icon */
.brand {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 5px;
  max-width: 100%;
  margin: 0;
  padding: 2px 9px;
  border-radius: var(--radius-pill);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-medium);
  line-height: 1.4;
}

.brand svg {
  width: 12px;
  height: 12px;
  flex: none;
  color: var(--color-primary);
}

.brand span {
  min-width: 0;
  overflow: hidden;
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

/* Soft green chip. The negative margin cancels the padding, so the row height is unchanged. */
.save {
  align-self: flex-start;
  margin-block: -1px;
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  background: var(--color-success-bg);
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

  .combo-card.is-pair .image-wrap::after {
    width: 22px;
    height: 22px;
    margin: -11px 0 0 -11px;
    font-size: 16px;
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