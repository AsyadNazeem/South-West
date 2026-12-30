import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { renderHomeIntroduction } from '../scripts/homepageStructuredData.mjs'
import { landingView } from '../src/utils/landingPage.js'

const exec = promisify(execFile)
const id = '6494822f-0ea2-477d-881c-d88d86a6c48c'

test('homepage initial content has a single heading and escaped public navigation', () => {
  const html = renderHomeIntroduction([['/category/memory', 'Memory & Storage'], ['/product/item-' + id, '<Memory>']])
  assert.equal([...html.matchAll(/<h1(?:\s[^>]*)?>/g)].length, 1)
  assert.match(html, /data-home-catalogue/)
  assert.match(html, /Memory &amp; Storage/)
  assert.match(html, /&lt;Memory&gt;/)
  for (const route of ['shop', 'offers', 'categories', 'brands', 'shipping', 'returns']) {
    assert.ok(html.includes('href="/' + route + '"'), route)
  }
})

test('strict build writes its reviewed catalogue highlights into initial homepage HTML', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'sw-home-highlight-'))
  try {
    const dist = join(workspace, 'dist')
    await mkdir(dist)
    await writeFile(join(dist, 'index.html'), '<html><head></head><body><div id="app"></div></body></html>')
    await writeFile(join(dist, 'home-catalogue.json'), JSON.stringify([['/category/memory', 'Memory & Storage']]))
    await exec(process.execPath, [new URL('../scripts/homepageStructuredData.mjs', import.meta.url).pathname], {
      cwd: workspace, env: {...process.env, SW_SEO_STRICT_REFRESH: '1'}
    })
    const html = await readFile(join(dist, 'index.html'), 'utf8')
    assert.match(html, /data-home-catalogue/)
    assert.match(html, /<a href="\/category\/memory">Memory &amp; Storage<\/a>/)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('collection descriptions name actual products and preserve collection URLs', () => {
  const brand = {kind:'brand', slug:'kingston', name:'Kingston', description:'Shared description'}
  const product = {item_name:'Canvas Select Plus', public_id:id, slug:'canvas-select-plus'}
  const view = landingView(brand, 1, 1, [product])
  assert.match(view.meta.description, /Kingston.*Canvas Select Plus/)
  assert.equal(view.meta.path, '/brand/kingston')
  assert.equal(view.meta.index, true)
  assert.equal(landingView(brand, 1, 0, []).meta.index, false)
})

test('PHP Offers and combo gateway use only authoritative current catalogue data', {
  skip: !process.env.SEO_TEST_PHP_CGI
}, async () => {
  const server = createServer()
  const dir = await mkdtemp(join(tmpdir(), 'sw-storefront-seo-'))
  let offers = [{slug:'fixture-memory', public_id:id, item_name:'Memory $1 <Pack>', price:4290, currency:'LKR',
    available_quantity:4,image:'/uploads/fixture.webp'}]
  let offerStatus = 200
  const paths = []
  try {
    server.on('request', (request, response) => {
      const path = request.url
      paths.push(path)
      response.setHeader('Content-Type', 'application/json')
      if (path.startsWith('/api/store/products?')) {
        response.writeHead(offerStatus).end(JSON.stringify({success:true,data:offers}))
      } else if (path === '/api/store/combo-offers/fixture-combo') {
        response.end(JSON.stringify({data:{slug:'fixture-combo'}}))
      } else if (path.endsWith('/outage')) {
        response.writeHead(503).end('{}')
      } else {
        response.writeHead(404).end(JSON.stringify({message:'Combo offer not found.'}))
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const gateway = join(dir, 'storefront-seo-route.php')
    await copyFile(new URL('../public/storefront-seo-route.php', import.meta.url), gateway)
    await writeFile(join(dir, 'offers.html'), '<meta name="robots" content="index, follow"><main data-static-listing-preview>Browse the shop</main>')
    await writeFile(join(dir, 'utility-shell.html'), '<meta name="robots" content="noindex, nofollow">Utility shell')
    await writeFile(join(dir, '404.html'), 'Page not found')
    const request = async path => (await exec(process.env.SEO_TEST_PHP_CGI, ['-q', '-f', gateway], {
      env: {...process.env, REQUEST_URI:path, SW_PRODUCT_RESOLVER_LOOPBACK_PORT:String(server.address().port)}
    })).stdout
    const active = await request('/offers')
    assert.match(active, new RegExp('/product/fixture-memory-' + id))
    assert.ok(active.includes('Memory $1 &lt;Pack&gt;'))
    assert.match(active, /LKR 4,290\.00 · In stock/)
    assert.match(active, /\/uploads\/fixture.webp/)
    assert.equal(paths[0], '/api/store/products?paginate=1&limit=20&sort=relevance&order=stable&offers=1')
    const filtered = await request('/offers?brand=1')
    assert.match(filtered, /noindex, nofollow/)
    assert.equal(paths.length, 1)
    offers = [{...offers[0], price:3890}]
    const repriced = await request('/offers')
    assert.match(repriced, /LKR 3,890\.00/)
    assert.doesNotMatch(repriced, /4,290\.00/)
    offers = []
    const empty = await request('/offers?utm_source=fixture')
    assert.match(empty, /No current product offers/)
    assert.doesNotMatch(empty, /fixture-memory/)
    offerStatus = 503
    assert.match(await request('/offers'), /Browse the shop/)
    assert.equal(await request('/combo-offers/unknown'), 'Page not found')
    assert.equal(await request('/combo-offers/invalid/extra'), 'Page not found')
    const combo = await request('/combo-offers/fixture-combo')
    assert.match(combo, /Utility shell/)
    assert.match(combo, /noindex, follow/)
    assert.doesNotMatch(combo, /nofollow/)
    assert.match(await request('/combo-offers/outage'), /Utility shell/)
  } finally {
    server.close()
    await rm(dir, {recursive:true,force:true})
  }
})

test('homepage content and public navigation survive Vue mount at six viewport widths', {
  skip: !process.env.CHROME_BIN || !process.env.SEO_TEST_CUSTOMER_DIST,
  timeout: 45000
}, async () => {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN, args:['--disable-background-networking']})
  const site = 'https://southwest.lk'
  const dist = process.env.SEO_TEST_CUSTOMER_DIST
  try {
    for (const [width, seasonal] of [[320, true], [360, false], [390, true], [768, false], [1024, true], [1440, false]]) {
      const viewport = {width, height:844}
      const staticPage = await browser.newPage({viewport, javaScriptEnabled:false})
      const livePage = await browser.newPage({viewport})
      const errors = []
      livePage.on('pageerror', error => errors.push(error.message))
      for (const page of [staticPage, livePage]) {
        await page.route('**/*', async route => {
          const url = new URL(route.request().url())
          if (route.request().method() !== 'GET') return route.abort()
          if (url.origin === 'https://fixture.invalid') {
            const now = Date.now()
            let data = []
            if (url.pathname.endsWith('/website-theme/active')) {
              data = seasonal ? {slug:'christmas', config:{}} : null
            } else if (url.pathname.endsWith('/campaign-countdown')) {
              data = {campaign_name:'Fixture promotion', start_date:new Date(now - 60000).toISOString(),
                end_date:new Date(now + 3600000).toISOString()}
            } else if (url.pathname.endsWith('/homepage-sections')) {
              data = ['hero_banner', 'shopping_benefits', 'just_for_you'].map((section_key, sort_order) =>
                ({section_key, sort_order, is_active:true}))
            } else if (url.pathname.endsWith('/homepage-banners')) {
              data = [{id:1, title:'Fixture promotion', image_url:site + '/SWLogo.webp'}]
            }
            return route.fulfill({json:{success:true,data,server_time:new Date(now).toISOString(),
              pagination:{hasMore:false}}, headers:{'access-control-allow-origin':'*'}})
          }
          if (url.origin !== site || url.pathname.includes('/meta-measurement')) return route.abort()
          const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
          try {
            await route.fulfill({path:join(dist, path)})
          } catch {
            await route.fulfill({status:404, body:'Fixture resource unavailable'})
          }
        })
        await page.goto(site, {waitUntil:'domcontentloaded'})
      }
      await livePage.locator('footer').waitFor()
      await livePage.locator('.homepage-banner').waitFor()
      await livePage.locator('.countdown-inline').waitFor()
      assert.equal(await livePage.locator('html').getAttribute('data-website-theme'), seasonal ? 'christmas' : null)
      const [countdown, banner, directory] = await Promise.all(
        ['.countdown-inline', '.homepage-banner', '.home-introduction'].map(selector => livePage.locator(selector).boundingBox())
      )
      assert.ok(countdown.y < banner.y && banner.y + banner.height <= directory.y, width + 'px section order')
      const firstLink = livePage.locator('.home-introduction a').first()
      await firstLink.focus()
      assert.equal(await firstLink.evaluate(element => element.matches(':focus-visible')), true)

      const snapshot = page => page.evaluate(() => ({
        text: document.querySelector('.home-introduction h1')?.textContent.trim(),
        links: [...document.querySelectorAll('.home-introduction a')].map(link => [link.getAttribute('href'), link.textContent.trim()]),
        overflow: document.documentElement.scrollWidth - innerWidth,
        headingCount: document.querySelectorAll('h1').length,
        directoryCount: document.querySelectorAll('.home-introduction').length,
        layout: getComputedStyle(document.querySelector('.home-introduction')).display,
      }))
      const initial = await snapshot(staticPage)
      const hydrated = await snapshot(livePage)
      assert.deepEqual(hydrated, initial, width + 'px')
      assert.equal(hydrated.headingCount, 1)
      assert.equal(hydrated.directoryCount, 1)
      assert.equal(hydrated.layout, "grid")
      assert.equal(hydrated.overflow, 0)
      assert.ok(hydrated.links.some(([path]) => path.startsWith('/product/')), 'Fixture must include an in-stock product')
      assert.deepEqual(errors, [])
      await staticPage.close()
      await livePage.close()
    }
  } finally {
    await browser.close()
  }
})
