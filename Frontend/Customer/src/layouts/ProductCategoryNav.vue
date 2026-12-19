<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import api from '@/services/api'
import CategoryNav from '@/layouts/CategoryNav.vue'

const roots = ref([])
const loading = ref(true)
const error = ref('')
const request = new AbortController()

onMounted(async () => {
  try {
    const response = await api.get('/store/categories', {
      signal: request.signal
    })

    const payload = response.data

    const categories = Array.isArray(payload)
      ? payload
      : payload?.data ?? payload?.categories ?? []

    if (!Array.isArray(categories)) {
      throw new Error('Invalid category response')
    }

    roots.value = categories.filter(
      category => category.parent_id == null
    )
  } catch (err) {
    if (!request.signal.aborted) {
      error.value = 'Unable to load categories.'
    }
  } finally {
    if (!request.signal.aborted) {
      loading.value = false
    }
  }
})

onBeforeUnmount(() => request.abort())
</script>

<template>
  <CategoryNav
    :roots="roots"
    :loading="loading"
    :error="error"
    active-category=""
  />
</template>
