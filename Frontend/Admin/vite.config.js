import { stagingBuild } from '../stagingBuild.mjs'
import { fileURLToPath, URL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig, mergeConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => mergeConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
}, mode === 'staging' ? stagingBuild() : {}))
