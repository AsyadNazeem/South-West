// Shared by the two staging SPA builds. Emit only public media from the source tree.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const apiOrigin = 'https://api-staging.southwest.lk'
const publicSettings = {
  VITE_API_URL: apiOrigin + '/api',
  VITE_MEDIA_URL: apiOrigin,
  VITE_GA_MEASUREMENT_ID: '',
  VITE_GTM_CONTAINER_ID: '',
  VITE_GOOGLE_AUTH_START_URL: '',
  VITE_PAYABLE_SANDBOX: 'false',
}

export function stagingBuild({ customerSdk = false } = {}) {
  const settings = { ...publicSettings, VITE_STAGING_SDK: String(customerSdk) }
  return {
    envDir: false,
    envPrefix: [],
    define: Object.fromEntries(Object.entries(settings).map(([key, value]) =>
      ['import.meta.env.' + key, JSON.stringify(value)])),
    publicDir: 'public',
    build: { outDir: 'dist-staging', copyPublicDir: false },
    plugins: [{
      name: 'isolated-staging-assets',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          return html.replaceAll('%VITE_API_URL%', publicSettings.VITE_API_URL)
            .replaceAll('https://southwest.lk/', 'https://staging.southwest.lk/')
            .replace(/<meta name="robots"[^>]*>/gi, '')
            .replace('<head>', '<head>\n<meta name="robots" content="noindex, nofollow">\n<meta http-equiv="Content-Security-Policy" content="connect-src https://api-staging.southwest.lk; img-src \'self\' https://api-staging.southwest.lk data: blob:; form-action \'self\'; object-src \'none\'">')
        },
      },
      generateBundle() {
        const emitAssets = (prefix = '') => {
          for (const entry of readdirSync(join('public', prefix), { withFileTypes: true })) {
            const fileName = prefix + entry.name
            if (entry.isDirectory()) emitAssets(fileName + '/')
            else if (entry.isFile() && /\.(png|webp|svg|ttf)$/i.test(entry.name))
              this.emitFile({ type: 'asset', fileName, source: readFileSync(join('public', fileName)) })
          }
        }
        emitAssets()
        this.emitFile({ type: 'asset', fileName: 'robots.txt', source: 'User-agent: *\nDisallow: /\n' })
      },
    }],
  }
}
