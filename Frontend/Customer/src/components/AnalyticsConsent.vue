<script setup>
import { ref } from 'vue'
import {
  advertisingChoiceNeedsUpdate, advertisingConsent, getAnalyticsChoice, isPrivateAnalyticsDocument, setCookiePreferences,
} from '@/services/analytics'

const open = ref(!getAnalyticsChoice() || !advertisingConsent() || advertisingChoiceNeedsUpdate())
const managing = ref(false)
const analytics = ref(false)
const advertising = ref(false)

function manage() {
  analytics.value = getAnalyticsChoice() === 'accepted'
  advertising.value = advertisingConsent().startsWith('accepted:') && !advertisingChoiceNeedsUpdate()
  managing.value = true
  open.value = true
}

function choose(allowAnalytics, allowAdvertising) {
  setCookiePreferences(allowAnalytics, allowAdvertising)
  open.value = managing.value = false
}
</script>

<template>
  <template v-if="!isPrivateAnalyticsDocument">
    <aside v-if="open" class="cookie-panel" aria-label="Cookie preferences">
      <p>Essential cookies keep the store working. You can choose whether to allow optional analytics and advertising cookies.</p>
      <p>With advertising consent, Meta may receive browser information, shopping activity and a hashed identifier created for this consent choice. You can withdraw consent in Cookie settings.</p>
      <fieldset v-if="managing">
        <legend>Optional cookies</legend>
        <label><input v-model="analytics" type="checkbox"> Analytics</label>
        <label><input v-model="advertising" type="checkbox"> Advertising and marketing</label>
      </fieldset>
      <div class="cookie-actions">
        <button type="button" @click="choose(false, false)">Reject optional</button>
        <button v-if="managing" type="button" @click="choose(analytics, advertising)">Save preferences</button>
        <button v-else type="button" @click="manage">Manage preferences</button>
        <button type="button" @click="choose(true, true)">Accept all</button>
      </div>
    </aside>
    <button v-else class="cookie-settings" type="button" @click="manage">Cookie settings</button>
  </template>
</template>

<style scoped>
.cookie-panel, .cookie-settings {
  position: fixed;
  z-index: 1200;
  inset-inline-start: 1rem;
  bottom: 1rem;
  background: var(--color-surface, white);
  color: var(--color-text, #263238);
  border: 1px solid var(--color-border, #dce2e7);
  border-radius: .6rem;
}
.cookie-panel { width: min(32rem, calc(100% - 2rem)); padding: 1rem; box-shadow: 0 8px 30px #172b3a24; }
.cookie-actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .75rem; }
.cookie-panel label { display: block; }
.cookie-panel button, .cookie-settings { padding: .4rem .65rem; cursor: pointer; }
</style>
