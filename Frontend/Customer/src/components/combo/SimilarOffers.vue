<script setup>
import { ref, watch } from 'vue'
import ComboOfferCard from './ComboOfferCard.vue'
import api from '@/services/api'

const props = defineProps({
  slug: { type: String, required: true }
})

const offers = ref([])

watch(() => props.slug, async (slug, oldSlug, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())

  offers.value = []
  if (!slug) return

  try {
    const response = await api.get('/store/combo-offers', {
      params: { page: 1 },
      signal: controller.signal,
      quiet: true
    })

    if (controller.signal.aborted) return

    const rows = response.data?.data
    const seen = new Set([slug])

    offers.value = (Array.isArray(rows) ? rows : [])
      .filter(offer => {
        if (!offer?.slug || seen.has(offer.slug)) return false
        seen.add(offer.slug)
        return true
      })
      .sort((a, b) => Number(Boolean(b.available)) - Number(Boolean(a.available)))
      .slice(0, 6)
  } catch {
    if (!controller.signal.aborted) offers.value = []
  }
}, { immediate: true })
</script>

<template>
  <section
    v-if="offers.length"
    class="similar-offers"
    aria-labelledby="similar-offers-heading"
  >
    <div class="similar-header">
      <div>
        <p class="similar-eyebrow">DISCOVER MORE</p>
        <h2 id="similar-offers-heading">Similar Offers</h2>
        <p class="similar-description">
          You might also be interested in these combo offers.
        </p>
      </div>

    </div>

    <div class="similar-grid">
      <ComboOfferCard
        v-for="offer in offers"
        :key="offer.slug"
        :offer="offer"
      />
    </div>
  </section>
</template>

<style scoped>
.similar-offers {
  width: min(var(--container-store, 1440px), 94%);
  margin: 34px auto 0;
  padding-bottom: 40px;
}

.similar-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
}

.similar-eyebrow {
  margin: 0 0 5px;
  color: var(--color-primary);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .1em;
}

.similar-header h2 {
  margin: 0;
  color: var(--color-text);
  font-size: clamp(21px, 2.5vw, 27px);
  font-weight: 750;
}

.similar-description {
  margin: 7px 0 0;
  color: var(--color-text-muted);
  font-size: 14px;
}



.similar-grid {
  --card-min: 160px;
  --grid-gap: var(--space-5);

  display: grid;
  grid-template-columns: repeat(
    auto-fill,
    minmax(
      min(100%, max(
        var(--card-min),
        calc((100% - 5 * var(--grid-gap)) / 6)
      )),
      1fr
    )
  );
  gap: var(--grid-gap);
}

@media (max-width: 860px) {
  .similar-grid {
    --grid-gap: var(--space-4);
  }
}

@media (max-width: 600px) {
  .similar-grid {
    --card-min: 140px;
  }
}

@media (max-width: 420px) {
  .similar-grid {
    --grid-gap: var(--space-3);
  }
}
</style>
