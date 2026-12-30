<script setup>
import { getColorSwatchStyle } from '@/utils/colorSwatch'

import { computed } from 'vue'
import VariantSelector from '@/components/VariantSelector.vue'
import { buildVariantChoices, choiceColors, chooseOption, normalizeAttributes } from '@/utils/variantSelection'
import { formatComboAmount } from '@/utils/comboCatalogue'

const props = defineProps({
  variants: { type: Array, required: true },
  selected: String,
  pending: Boolean
})
const emit = defineEmits(['select'])
const options = computed(() => {
  const grouped = buildVariantChoices(
  props.variants.map(variant => ({ ...variant, available_quantity: variant.in_stock ? 1 : 0 })),
  [...new Set(props.variants.flatMap(variant => Object.keys(normalizeAttributes(variant.attributes))))]
  )
  return {
    ...grouped,
    choices: grouped.choices.map(group => group.options.length === 1 &&
      (!group.name || group.name === 'Not specified')
      ? { ...group, name: group.options[0].name }
      : group)
  }
})
const choice = computed(() => options.value.choices.find(entry => entry.options.some(option => option.id === props.selected)) ||
  (options.value.choices.length === 1 ? options.value.choices[0] : undefined))
const colors = computed(() => choiceColors(choice.value).filter(color => color.name))
const color = computed(() => colors.value.find(entry => entry.id === props.selected)?.name || '')
function selectChoice(key) {
  const next = chooseOption(options.value.choices.find(entry => entry.key === key), color.value)
  if (next) emit('select', next.id)
}
function swatchStyle(entry) {
  return getColorSwatchStyle(entry)
}
</script>

<template>
  <fieldset class="combo-picker" :aria-busy="pending">
    <legend class="sr-only">Choose an eligible variant</legend>
    <VariantSelector
      :label="options.labels.filter(Boolean).join(' / ') || 'Choose variant'"
      :choices="options.choices"
      :show-choices="options.choices.length > 1 || !colors.length"
      :selected-key="selected ? choice?.key : ''"
      :selected-name="selected ? choice?.name : ''"
      :colors="colors"
      :selected-color="color"
      :swatch-style="swatchStyle"
      @select-choice="selectChoice"
      @select-color="emit('select', $event.id)"
    />
    <div class="variant-pricing">
      <div class="variant-pricing-header">
        <span>Variant</span>
        <span>Additional price</span>
      </div>

      <ul class="variant-prices" aria-label="Variant prices and availability">
        <li
          v-for="variant in variants"
          :key="variant.id"
          :class="{
            selected: variant.id === selected,
            unavailable: !variant.in_stock
          }"
        >
          <div class="variant-info">
            <span class="variant-name">{{ variant.variant_name }}</span>
            <span v-if="!variant.in_stock" class="variant-status">
              Currently unavailable
            </span>
            <span v-else-if="variant.id === selected" class="variant-status">
              Selected variant
            </span>
          </div>

          <span
            class="variant-amount"
            :class="{ included: Number(variant.price_addition) <= 0 }"
          >
            {{ Number(variant.price_addition) > 0
              ? '+ ' + formatComboAmount(variant.price_addition)
              : 'Included' }}
          </span>
        </li>
      </ul>
    </div>
  </fieldset>
</template>

<style scoped>
.combo-picker { margin: 0; border: 0; padding: 0; min-width: 0; }
.combo-picker :deep(.vs-choice-title) { white-space: normal; overflow-wrap: anywhere; }

.variant-pricing {
  margin: 20px 0 16px;
  border: 1px solid var(--color-border-soft);
  border-radius: 10px;
  overflow: hidden;
}

.variant-pricing-header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 14px;
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: .04em;
  text-transform: uppercase;
}

.variant-prices {
  list-style: none;
  padding: 0;
  margin: 0;
}

.variant-prices li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-top: 1px solid var(--color-border-soft);
  background: var(--color-surface);
}

.variant-prices li.selected {
  background: color-mix(
    in srgb, var(--color-primary) 6%, var(--color-surface)
  );
  box-shadow: inset 3px 0 var(--color-primary);
}

.variant-info {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.variant-name {
  font-size: 13px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.variant-status {
  font-size: 11px;
  color: var(--color-text-muted);
}

.variant-amount {
  flex-shrink: 0;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}

.variant-amount.included {
  color: var(--color-success, #176c49);
}

.selected .variant-name,
.selected .variant-status,
.selected .variant-amount:not(.included) {
  color: var(--color-primary);
}

.selected .variant-name {
  font-weight: 700;
}

.variant-prices li.unavailable {
  opacity: .55;
}

@media (max-width: 480px) {
  .variant-prices li,
  .variant-pricing-header {
    padding: 10px;
    gap: 8px;
  }

  .variant-name,
  .variant-amount {
    font-size: 12px;
  }
}

.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
</style>
