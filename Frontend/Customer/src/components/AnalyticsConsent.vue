<script setup>
import { ref } from 'vue'
import { Cookie } from 'lucide-vue-next'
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

      <div class="cookie-heading">
        <div class="cookie-icon">
          <Cookie :size="23" aria-hidden="true" />
        </div>
        <div>
          <h2>Your privacy matters</h2>
          <span>A better shopping experience</span>
        </div>
      </div>
      <p>Essential cookies keep the store working. You can choose whether to allow optional analytics and advertising cookies.</p>
      <p>With advertising consent, Meta may receive browser information, shopping activity and, when restricted matching is enabled, a hashed identifier created for this consent choice. You can withdraw consent in Cookie settings.</p>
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
    <button
      v-else
      class="cookie-settings"
      type="button"
      aria-label="Cookie settings"
      title="Cookie settings"
      @click="manage"
    >
      <Cookie :size="15" aria-hidden="true" />
    </button>
  </template>
</template>


<style scoped>
.cookie-panel, .cookie-settings {
  position: fixed;
  z-index: 1200;
  inset-inline-start: 1rem;
  bottom: max(1rem, env(safe-area-inset-bottom));
  background: #fff;
  color: #35443c;
  border: 1px solid #dce5df;
}

.cookie-panel {
  box-sizing: border-box;
  width: min(410px, calc(100% - 2rem));
  padding: 20px;
  border-radius: 16px;
  box-shadow: 0 12px 40px #123b2926;
  font-size: 13px;
  line-height: 1.6;
  max-height: calc(100dvh - 2rem);
  overflow-y: auto;
}

.cookie-heading {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.cookie-icon {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 44px;
  height: 44px;
  background: #e8f2eb;
  color: #174b35;
  border-radius: 12px;
}

.cookie-heading h2 {
  margin: 0;
  color: #174b35;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.4;
}

.cookie-heading span {
  color: #52605a;
  font-size: 12px;
}

.cookie-panel p {
  margin: 0 0 10px;
}

.cookie-panel p + p {
  color: #52605a;
  font-size: 12px;
}

.cookie-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
  margin-top: 16px;
}

.cookie-panel button {
  min-height: 44px;
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid #174b35;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.cookie-actions button:first-child,
.cookie-actions button:last-child {
  background: #174b35;
  color: #fff;
}

.cookie-actions button:first-child:hover,
.cookie-actions button:last-child:hover {
  background: #103b29;
}

.cookie-actions button:nth-child(2) {
  grid-column: 1 / -1;
  grid-row: 2;
  background: transparent;
  color: #52605a;
  border: 0;
  text-decoration: underline;
}

.cookie-panel fieldset {
  border: 1px solid #dce5df;
  border-radius: 8px;
  margin: 12px 0 0;
  padding: 8px 12px;
}

.cookie-panel legend {
  padding: 0 5px;
  font-weight: 600;
}

.cookie-panel label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
}

.cookie-panel input {
  accent-color: #174b35;
  width: 16px;
  height: 16px;
}

.cookie-settings {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: 50%;
  color: #174b35;
  cursor: pointer;
  box-shadow: 0 3px 12px #123b2918;
}

.cookie-panel button:focus-visible,
.cookie-panel input:focus-visible,
.cookie-settings:focus-visible {
  outline: 2px solid #174b35;
  outline-offset: 3px;
}

@media (max-width: 480px) {
  .cookie-panel {
    inset-inline-start: .75rem;
    bottom: max(.75rem, env(safe-area-inset-bottom));
    width: calc(100% - 1.5rem);
    padding: 15px;
  }
}
</style>
