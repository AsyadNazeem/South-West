import { stagingBuild } from '../stagingBuild.mjs'
import {sourceIdentity} from './scripts/seoSource.mjs'
import { fileURLToPath, URL } from 'node:url'

import { defineConfig, mergeConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ isSsrBuild, mode }) => mergeConfig({
  publicDir: isSsrBuild ? false : 'public',
  build: isSsrBuild ? {
    rolldownOptions: {
      output: { entryFileNames: '[name].mjs', chunkFileNames: 'assets/[name]-[hash].mjs' },
    },
  } : { manifest: true },
  plugins: [vue(),{name:'seo-source-identity',apply:'build',transformIndexHtml:()=>[
    {tag:'meta',attrs:{name:'southwest-seo-source',content:sourceIdentity()},injectTo:'head'}
  ]}],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
      },
    },
  },
}, mode === 'staging' ? stagingBuild({ customerSdk: process.env.SW_STAGING_SDK === 'true' }) : {}))
