<script setup>
import { computed, ref, watch } from 'vue'
import SearchableSelect from './SearchableSelect.vue'
import api from '@/services/api'
import { lookupPostcode } from '@/utils/postcodeLookup'
import { postalFormatError, validPostalFormat } from '@/utils/sriLankanAddress'

const props = defineProps({
  id: { type: String, required: true },
  autocomplete: { type: String, default: 'postal-code' },
})
const code = defineModel({ type: String, default: '' })
const query = ref('')
const searchOpen = ref(false)
const touched = ref(false)
const exact = ref({ message: '', invalid: false })
const search = ref({ message: '', results: [] })

const locality = ref('')

const displayLabel = computed(() =>
  code.value
    ? [code.value, locality.value].filter(Boolean).join(' · ')
    : ''
)

const searchMessage = computed(() =>
  query.value.trim().length < 2
    ? 'Enter at least 2 characters to search.'
    : search.value.message || 'Searching…'
)

const postalOptions = computed(() =>
  Array.from(
    new Map(
      search.value.results.map(row => [String(row.code), row])
    ).values()
  )
)

watch(code, (value, _, onCleanup) => {
  locality.value = ''
  exact.value = { message: '', invalid: false }
  if (!validPostalFormat(value)) {
    exact.value = { message: postalFormatError, invalid: true }
    return
  }

  const controller = new AbortController()
  exact.value.message = 'Looking up postal code…'
  const timer = setTimeout(async () => {
    try {
      const results = await lookupPostcode(value)
      if (!controller.signal.aborted) {
        locality.value = results.map(row => row.locality).join(', ')
        exact.value.message = ''
      }
    } catch (error) {
      if (controller.signal.aborted) return
      exact.value = {
        message: error.response?.data?.message || 'Unable to look up the postal code. Please try again.',
        invalid: error.response?.status === 404,
      }
    }
  }, 250)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
}, { immediate: true })

watch([query, searchOpen], ([value, open], _, onCleanup) => {
  search.value = { message: '', results: [] }
  if (!open || value.trim().length < 2) return
  const controller = new AbortController()
  search.value.message = 'Searching…'
  const timer = setTimeout(async () => {
    try {
      const { data } = await api.get('/postcodes', {
        params: { q: value.trim() }, signal: controller.signal,
      })
      if (controller.signal.aborted) return
      search.value = {
        results: data.results,
        message: data.results.length ? '' : 'No matching post offices found.',
      }
    } catch (error) {
      if (controller.signal.aborted) return
      search.value.message = error.response?.data?.message || 'Unable to search. Please try again.'
    }
  }, 300)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
})

function selectCode(value) {
  code.value = String(value)
  touched.value = true
  searchOpen.value = false
  query.value = ''
}
</script>

<template>
  <div class="postal-code-field">
    <SearchableSelect
      :id="id"
      :model-value="code"
      :options="postalOptions"
      :get-value="row => String(row.code)"
      :get-label="row => `${row.code} · ${row.locality}`"
      :display-label="displayLabel"
      :empty-text="searchMessage"
      :invalid="(touched || Boolean(code)) && exact.invalid"
      :describedby="`${id}-status`"
      placeholder="Search town or postal code"
      remote
      @search="query = $event"
      @open-change="searchOpen = $event"
      @update:model-value="selectCode"
      @blur="touched = true"
    />

    <p
      :id="`${id}-status`"
      class="postal-status"
      :class="{ invalid: exact.invalid }"
      role="status"
    >
      {{ touched || code ? exact.message : '' }}
    </p>
  </div>
</template>

<style scoped>
.postal-code-field {
  display: grid;
  gap: 6px;
  min-width: 0;
  width: 100%;
}

.postal-status {
  margin: 0;
  font-size: var(--font-size-xs, 12px);
  line-height: 1.5;
  color: var(--color-text-muted);
}

.postal-status:empty {
  display: none;
}

.postal-status.invalid {
  color: var(--color-danger, #9e2727);
}
</style>
