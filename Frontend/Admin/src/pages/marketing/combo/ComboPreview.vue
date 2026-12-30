<script setup>
import { ref, watch } from 'vue'
import { Image } from 'lucide-vue-next'
import { comboApi } from '@/api/comboOfferApi'

const props = defineProps({ preview: Object, alt: { type: String, default: '' } })
const source = ref('')

watch(() => props.preview?.url, async (url, _, onCleanup) => {
  const controller = new AbortController()
  let objectUrl
  source.value = ''
  onCleanup(() => {
    controller.abort()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  })
  if (!url) return
  try {
    const blob = await comboApi.image(url, controller.signal)
    if (!controller.signal.aborted) source.value = objectUrl = URL.createObjectURL(blob)
  } catch {
    // The placeholder covers absent, invalid or inaccessible previews.
  }
}, { immediate: true })
</script>

<template>
  <div class="co-preview">
    <img v-if="source" :src="source" :alt="alt">
    <Image v-else :size="22" aria-hidden="true" />
  </div>
</template>
