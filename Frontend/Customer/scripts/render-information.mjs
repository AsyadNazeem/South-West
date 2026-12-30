// Built with Vite SSR so the static document uses the same Vue templates as the client.
import { readFile, writeFile } from 'node:fs/promises'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { informationRoutes } from '../src/router/informationRoutes.js'
import { listingMeta } from '../src/router/listingMeta.js'
import { insertListingPreview } from './listingPreview.mjs'
import { SITE_ORIGIN } from '../src/utils/productSeo.js'
import { escapeHtml, removeCanonical, updateCanonical, updateMeta } from './htmlMeta.mjs'

const template = await readFile('dist/index.html', 'utf8')
const manifest = JSON.parse(await readFile('dist/.vite/ssr-manifest.json', 'utf8'))

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    ...informationRoutes,
    // RouterLink also resolves destinations outside this set, such as /shop.
    { path: '/:pathMatch(.*)*', component: {} },
  ],
})
function pageHtml(path, meta) {
  const canonical = SITE_ORIGIN + path
  let html = updateCanonical(template, canonical)
    .replace(/<title>.*?<\/title>/s, () => `<title>${escapeHtml(meta.title)}</title>`)
  for (const [attribute, key, value] of [
    ['name', 'description', meta.description],
    ['name', 'robots', meta.index ? 'index, follow' : 'noindex, nofollow'],
    ['property', 'og:url', canonical],
    ['property', 'og:title', meta.title],
    ['property', 'og:description', meta.description],
    ['name', 'twitter:title', meta.title],
    ['name', 'twitter:description', meta.description],
    ['name', 'twitter:image', SITE_ORIGIN + '/SWShareImage.png'],
  ]) {
    html = updateMeta(html, attribute, key, value)
  }
  return html
}

for (const [path, meta] of Object.entries(listingMeta)) {
  await writeFile('dist' + path + '.html', insertListingPreview(pageHtml(path, meta), path))
}

await writeFile('dist/shop-filtered.html', insertListingPreview(pageHtml('/shop', {...listingMeta['/shop'], index:false}), '/shop'))

for (const { path, meta } of informationRoutes) {
  await router.push(path)
  const app = createSSRApp({ render: () => h(RouterView) })
  app.use(router)
  const context = {}
  const content = await renderToString(app, context)
  const styles = new Set([...context.modules].flatMap(id => manifest[id] || [])
    .filter(file => file.endsWith('.css')))
  let html = pageHtml(path, meta)
  const css = [...styles].map(file => `<link rel="stylesheet" href="${escapeHtml(file)}">`).join('\n')
  html = html.replace('</head>', () => css + '\n</head>')
    .replace('<div id="app"></div>', () => `<div id="app">${content}</div>`)
  await writeFile('dist' + path + '.html', html)
}
console.log(`Generated ${informationRoutes.length} static information pages.`)

// Unbuilt products and private SPA routes must not inherit the home canonical.
const shell = removeCanonical(template)
  .replace(/<meta\s+[^>]*\bproperty\s*=\s*["']og:url["'][^>]*>/gi, '')
await writeFile('dist/app-shell.html', shell)
let utility = shell.replace(/<title>.*?<\/title>/s, '<title>Customer services | South West</title>')
  .replace(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi, '')
for (const [attribute, name, value] of [
  ['name', 'robots', 'noindex, nofollow'], ['name', 'description', 'South West customer services.'],
  ['property', 'og:title', 'Customer services | South West'], ['property', 'og:description', 'South West customer services.'],
  ['name', 'twitter:title', 'Customer services | South West'], ['name', 'twitter:description', 'South West customer services.'],
]) utility = updateMeta(utility, attribute, name, value)
await writeFile('dist/utility-shell.html', utility)
await writeFile('dist/browse-filtered.html', updateMeta(shell, 'name', 'robots', 'noindex, nofollow')
  .replace('<div id="app"></div>', '<div id="app"><nav aria-label="Store navigation"><a href="/shop">Shop all products</a></nav></div>'))
