<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import ComboOfferCard from '@/components/combo/ComboOfferCard.vue'
import { featuredCombos } from '@/services/comboCatalogue'

const offers = ref([])
const rail = ref(null)
const canPrev = ref(false)
const canNext = ref(false)

// Arrows show only when there is more to scroll in that direction
function updateArrows() {
  const el = rail.value
  if (!el) return

  canPrev.value = el.scrollLeft > 4
  canNext.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
}

onMounted(async () => {
  window.addEventListener('resize', updateArrows)

  try {
    offers.value = await featuredCombos()
  } catch {
    offers.value = []
  }

  await nextTick()
  updateArrows()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateArrows)
})

function scroll(direction) {
  rail.value?.scrollBy({
    left: direction * rail.value.clientWidth * .85,
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
  })
}
</script>

<template>
  <section v-if="offers.length" class="combo-home" aria-labelledby="home-combo-heading">
    <header>
      <h2 id="home-combo-heading">Combo Offers</h2>

      <div class="combo-rail-actions">
        <RouterLink :to="{ name: 'combo-listing' }">
          View all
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
    </header>

    <div class="combo-rail-wrap">
      <button
        v-if="canPrev"
        type="button"
        class="rail-nav rail-nav-prev"
        aria-label="Previous combo offers"
        @click="scroll(-1)"
      >
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="m15 18-6-6 6-6" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>

      <ul
        ref="rail"
        class="combo-rail"
        tabindex="0"
        aria-label="Featured combo offers"
        @scroll.passive="updateArrows"
      >
        <li v-for="offer in offers" :key="offer.slug"><ComboOfferCard :offer="offer" /></li>
      </ul>

      <button
        v-if="canNext"
        type="button"
        class="rail-nav rail-nav-next"
        aria-label="Next combo offers"
        @click="scroll(1)"
      >
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="m9 18 6-6-6-6" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    </div>
  </section>
</template>

<style scoped>
/* Same width and left edge as the other home sections */
.combo-home {
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: var(--space-5) 0;
  box-sizing: border-box;
  color: var(--color-text);
}

/* ---------- Heading row ---------- */
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
}

h2 {
  margin: 0;
  color: var(--color-text);
  font-family: var(--font-family-display);
  font-size: var(--font-size-lg, 1.25rem);
  font-weight: var(--font-weight-bold);
  line-height: 1.3;
}

.combo-rail-actions a {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-primary);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  text-decoration: none;
  white-space: nowrap;
}

.combo-rail-actions a svg {
  width: 16px;
  height: 16px;
  transition: transform var(--transition-fast);
}

.combo-rail-actions a:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.combo-rail-actions a:hover svg {
  transform: translateX(3px);
}

.combo-rail-actions a:focus-visible {
  outline: 2px solid var(--color-focus-outline);
  outline-offset: 3px;
  border-radius: 4px;
}

/* ---------- Rail ---------- */
.combo-rail-wrap {
  position: relative;
}

/* The extra padding keeps the card hover lift and shadow from being clipped */
.combo-rail {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: calc((100% - 2 * var(--space-4)) / 3);
  gap: var(--space-4);
  margin: -8px -4px -32px;
  padding: 8px 4px 32px;
  overflow-x: auto;
  list-style: none;
  scroll-snap-type: x mandatory;
  scroll-padding-inline: 4px;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
}

.combo-rail::-webkit-scrollbar {
  display: none;
}

.combo-rail:focus-visible {
  outline: 2px solid var(--color-focus-outline);
  outline-offset: 2px;
  border-radius: 14px;
}

li {
  min-width: 0;
  scroll-snap-align: start;
}

/* ---------- Arrows: same circles as the product image arrows ---------- */
.rail-nav {
  position: absolute;
  top: 50%;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 1px solid var(--color-border-soft);
  border-radius: 50%;
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: 0 2px 10px rgb(0 0 0 / 14%);
  cursor: pointer;
  transform: translateY(-50%);
  transition:
    background var(--transition-fast),
    color var(--transition-fast),
    border-color var(--transition-fast),
    transform var(--transition-fast);
}

.rail-nav svg {
  width: 18px;
  height: 18px;
}

.rail-nav-prev {
  left: -14px;
}

.rail-nav-next {
  right: -14px;
}

.rail-nav:hover {
  border-color: var(--color-primary);
  background: var(--color-primary);
  color: var(--color-on-primary);
}

.rail-nav:active {
  transform: translateY(-50%) scale(0.94);
}

.rail-nav:focus-visible {
  outline: 2px solid var(--color-focus-outline);
  outline-offset: 2px;
}

/* Touch screens swipe, so no arrows covering the cards */
@media (hover: none) and (pointer: coarse) {
  .rail-nav {
    display: none;
  }
}

/* Equal-height cards */
.combo-rail > li {
  display: flex;
}

.combo-rail > li > * {
  width: 100%;
}

/* ---------- Responsive ---------- */
@media (max-width: 950px) {
  .combo-rail {
    grid-auto-columns: calc((100% - var(--space-4)) / 2);
  }

  .rail-nav-prev {
    left: 6px;
  }

  .rail-nav-next {
    right: 6px;
  }
}

@media (max-width: 600px) {
  .combo-rail {
    grid-auto-columns: 100%;
    gap: var(--space-3);
  }
}

@media (prefers-reduced-motion: reduce) {
  .rail-nav,
  .combo-rail-actions a svg {
    transition: none;
  }
}

/* ---------- Wide homepage combo cards ---------- */

.combo-rail :deep(.combo-card) {
  border-radius: 14px;
}

.combo-rail :deep(.image-wrap) {
  aspect-ratio: 2 / 1;
  margin: 6px 6px 0;
  border-radius: 10px;
}

.combo-rail :deep(.image-link img) {
  object-fit: contain;
  mix-blend-mode: normal;
}

.combo-rail :deep(.body) {
  padding: 14px 16px;
  gap: 8px;
}

.combo-rail :deep(.name) {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
}

.combo-rail :deep(.brand) {
  font-size: 12px;
}

.combo-rail :deep(.price-row) {
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 12px;
}

.combo-rail :deep(.price) {
  font-size: 20px;
  font-weight: 700;
}

.combo-rail :deep(.old-price) {
  font-size: 13px;
}

.combo-rail :deep(.save) {
  font-size: 12px;
}

.combo-rail :deep(.stock-chip) {
  font-size: 12px;
  padding: 4px 10px;
}

.combo-rail :deep(.stock-chip.ok) {
  display: inline-flex;
}

@media (max-width: 600px) {
  .combo-rail :deep(.body) {
    padding: 12px;
  }

  .combo-rail :deep(.name) {
    font-size: 15px;
  }

  .combo-rail :deep(.price) {
    font-size: 18px;
  }
}

</style>