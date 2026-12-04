import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { get } from 'node:http'
import { SITE_ORIGIN } from '../src/utils/productSeo.js'

// Run against the customer fixture build served by Apache, with a second
// loopback listener simulating HTTPS metadata set by a trusted front proxy.
const http = process.env.SEO_TEST_HTTP
const https = process.env.SEO_TEST_TLS
function request(origin, path, host = 'southwest.lk') {
  assert.equal(new URL(origin).hostname, '127.0.0.1')
  return new Promise((resolve, reject) => {
    get(origin + path, { agent: false, headers: { Host: host } }, res => {
      let html = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { html += chunk })
      res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, html }))
      res.on('error', reject)
    }).on('error', reject)
  })
}

test('storefront HTTP status, canonical HTML and normalization across hosts', { skip: !http || !https }, async () => {
  const sitemap = await request(https, '/sitemap.xml')
  assert.equal(sitemap.status, 200)
  const paths = [...sitemap.html.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => {
    const url = new URL(match[1])
    assert.equal(url.origin, SITE_ORIGIN)
    return url.pathname
  })
  const product = paths.find(path => path.startsWith('/product/'))
  assert.ok(product)
  for (const path of paths) {
    const page = await request(https, path)
    assert.equal(page.status, 200, path)
    assert.deepEqual([...page.html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m => m[1]), [SITE_ORIGIN + path])
    assert.ok(page.html.includes('property="og:url" content="' + SITE_ORIGIN + path + '"'))
  }

  const query = '?ref=a%2Fb&token=Aa%2B09'
  const destinations = new Map([['/index.html', '/'], [product + '.html', product],
    [product + '/index.html', product], [product + '/', product],
    [product.replace('/product/', '/PRODUCT/'), product]])
  for (const path of paths.filter(path => path !== '/' && !/^\/(?:product|category|brand)\//.test(path))) {
    for (const alias of [path + '.html', path + '/', path.toUpperCase(), path.toUpperCase() + '.HTML/']) {
      destinations.set(alias, path)
    }
  }
  for (const [origin, host] of [[http, 'southwest.lk'], [http, 'www.southwest.lk'],
    [https, 'www.southwest.lk'], [https, 'southwest.lk']]) {
    for (const [alias, finalPath] of destinations) {
      const redirect = await request(origin, alias + query, host)
      assert.equal(redirect.status, 301, alias)
      assert.equal(redirect.location, SITE_ORIGIN + finalPath + query, alias)
      const final = await request(https, finalPath + query)
      assert.equal(final.status, 200, finalPath)
      assert.equal(final.location, undefined)
    }
  }
  // Exercise the actual declared routes so a new client route without a server
  // mapping fails on refresh. Account children are relative to their parent.
  const source = await readFile(new URL('../src/router/index.js', import.meta.url), 'utf8')
  for (const [, pattern] of source.matchAll(/\bpath: '([^']*)'\s*,\s*(?:name|component):/g)) {
    if (pattern.startsWith('/shop/page/:page')) {
      const count = paths.filter(path => path.startsWith('/product/')).length
      assert.equal((await request(https,'/shop/page/2')).status, count > 20 ? 200 : 404)
      continue
    }
    if (pattern.includes('pathMatch') || pattern.includes('productSlug')) continue
    const path = (pattern.startsWith('/') ? pattern : '/account/' + pattern)
      .replace(/\/:\w+\?/g, '/TestCase123').replace(/\/$/, '') || '/'
    assert.equal((await request(https, path)).status, 200, path)
  }
  for (const path of ['/missing-route', '/product/missing', '/product/new-11111111-1111-1111-1111-111111111111', '/assets/absent.js', '/images/absent.webp']) {
    const res = await request(https, path)
    assert.equal(res.status, 404, path)
    assert.match(res.html, /Page not found/)
  }
  for (const path of ['/account/orders', '/checkout/address/test']) {
    const res = await request(https, path)
    assert.equal(res.status, 200, path)
    assert.doesNotMatch(res.html, /rel="canonical"/)
  }
  assert.equal((await request(http, '/api/store/products', 'api.southwest.lk')).location, undefined)
})

test('Shop page aliases, missing pages and filter responses have explicit server behaviour', { skip:!https },async()=>{
  const get = path => request(https,path)
  for(const path of ['/shop/page/0','/shop/page/-2','/shop/page/2.5','/shop/page/example','/shop/page/99999999999','/shop?page=1&page=2','/shop?page=0','/shop-filtered.html']){
    assert.equal((await get(path)).status,404,path)
  }
  for(const [path,canonical] of [['/shop/page/1','/shop'],['/shop?page=1','/shop'],['/shop?page=2','/shop/page/2']]){
    const res=await get(path)
    assert.equal(res.status,301,path)
    assert.equal(res.location,SITE_ORIGIN+canonical)
  }
  for(const query of ['category=2','brand=3','sort=name_asc','search=mouse']){
    const res=await get('/shop?'+query)
    assert.equal(res.status,200)
    assert.match(res.html,/name="robots" content="noindex, nofollow"/)
  }
  const sitemap=await get('/sitemap.xml')
  const n=(sitemap.html.match(/<loc>https:\/\/southwest.lk\/product\//g)||[]).length
  assert.equal((await get('/shop/page/'+(Math.ceil(n/20)+1))).status,404)
})

test('tracking-only Shop requests retain the landing page and clean canonical', {skip: !https}, async () => {
  for (const path of ['/shop', '/shop/page/2']) {
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'gclid', 'fbclid']) {
      const res = await request(https, path + '?' + key + '=example&gclid=click')
      assert.equal(res.status, 200)
      assert.deepEqual([...res.html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m=>m[1]), [SITE_ORIGIN + path])
      assert.match(res.html, /name="robots" content="index, follow"/)
    }
  }
  const suffix = '?utm_campaign=sale&brand=2'
  assert.equal((await request(https, '/shop/page/2'+suffix)).location, SITE_ORIGIN+'/shop'+suffix)
  assert.match((await request(https, '/shop'+suffix)).html, /name="robots" content="noindex, nofollow"/)
})

test('taxonomy gateway preserves tracking and returns authoritative statuses', {skip:!https}, async()=>{
  const sitemap=await request(https,'/sitemap.xml')
  const first=sitemap.html.match(/<loc>https:\/\/southwest\.lk(\/(?:category|brand)\/[^<]+)<\/loc>/)
  if (!first) throw new Error('Phase 4A HTTP fixture requires eligible landing pages')
  const path=first[1], query='?utm_source=chat&gclid=abc'
  for (const alias of [path+'/',path+'/page/1']) {
    const res=await request(https,alias+query)
    assert.equal(res.status,301)
    assert.equal(res.location,SITE_ORIGIN+path+query)
  }
  const res=await request(https,path+query)
  assert.equal(res.status,200)
  assert.ok(res.html.includes('href="'+SITE_ORIGIN+path+'"'))
  assert.match(res.html,/index, follow/)
  assert.match((await request(https,path+'?sort=name_asc')).html,/noindex, nofollow/)
  assert.match((await request(https,path+'?%75tm_source=chat')).html,/index, follow/)
  assert.match((await request(https,path+'?utm_source=chat&unexpected=1')).html,/noindex, nofollow/)
  for(const bad of [path+'/page/0',path+'/page/4999','/brand/does-not-exist','/landing-inventory.json','/landing-route.php',
    '/landing-'+path.slice(1).replace('/','-')+'--1.html']) assert.equal((await request(https,bad)).status,404,bad)
  if(process.env.SEO_TEST_LANDING_OUTAGE) assert.equal((await request(https,'/brand/fixture-unavailable')).status,503)
})
