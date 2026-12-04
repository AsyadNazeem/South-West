import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { readFile } from 'node:fs/promises'

const file = path => new URL('../dist/'+path,import.meta.url)
test('Shop discovery and navigation before and after JavaScript on desktop and mobile', {skip:!process.env.CHROME_BIN, timeout:60000}, async t=>{
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN})
  t.after(()=>browser.close())
  const html = await readFile(file('shop-page-2.html'),'utf8')
  const campaign = 'utm_source=ad&utm_medium=cpc&utm_campaign=sale&gclid=A123456789&fbclid=Click_53'
  const count = Math.max(...[...html.matchAll(/aria-label="Page (\d+)"/g)].map(match => Number(match[1])))
  const paths = [...html.matchAll(/<a href="(\/product\/[^"]+)"/g)].map(m=>m[1])
  assert.ok(paths.length)
  // Chrome may start a native middle-click navigation before automation attaches to the new tab.
  const server = createServer(async (req,res) => {
    const path = new URL(req.url,'http://localhost').pathname
    if (!paths.includes(path)) { res.writeHead(404).end(); return }
    try { res.writeHead(200,{'Content-Type':'text/html'}).end(await readFile(file(path.slice(1)+'.html'))) }
    catch { res.destroy() }
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const origin = 'http://127.0.0.1:'+server.address().port
  const catalog = new Map()
  for (let n = 1; n <= count; n++) {
    const listing = await readFile(file(n === 1 ? 'shop.html' : 'shop-page-'+n+'.html'), 'utf8')
    const hrefs = [...listing.matchAll(/<a href="(\/product\/[^"]+)"/g)].map(match => match[1])
    catalog.set(n, await Promise.all(hrefs.map(async path => {
      const productHtml = await readFile(file(path.slice(1)+'.html'), 'utf8')
      return JSON.parse(productHtml.match(/id="southwest-product-data" type="application\/json">([\s\S]*?)<\/script>/)[1]).product
    })))
  }
  const records = catalog.get(2)
  for (const enabled of [false,true]) for (const width of [375,1280]) {
    const page = await browser.newPage({javaScriptEnabled:enabled,viewport:{width,height:800}})
    const params=[]
    await page.context().route('**/*', async route=>{
      const url = new URL(route.request().url())
      if (url.origin === origin) {
        const path = url.pathname === '/' ? 'index.html' : url.pathname==='/shop' ? (url.searchParams.has('brand') || url.searchParams.has('category') ? 'shop-filtered.html':'shop.html')
          : url.pathname.startsWith('/shop/page/') ? 'shop-page-'+url.pathname.split('/').pop()+'.html'
          : url.pathname.slice(1)+(url.pathname.startsWith('/product/')?'.html':'')
        return route.fulfill({path:file(path).pathname})
      }
      const listing = url.pathname.endsWith('/store/products')
      const n = Number(url.searchParams.get('catalogPage'))
      if (listing) params.push(url.searchParams)
      return route.fulfill({headers:{'access-control-allow-origin':'*'},json:listing
        ? {success:true,data:catalog.get(n) || records,pagination:{totalPages:count,hasMore:n ? n < count : !url.searchParams.has('cursor'),seed:'abcd',nextCursor:'next'}}
        : {success:true,data:[]}})
    })
    if (!enabled) {
      await page.goto(origin)
      await page.getByRole('link',{name:'Shop all products'}).click()
    } else await page.goto(origin+'/shop?'+campaign)
    await page.getByRole('link',{name:'Page '+count,exact:true}).waitFor()
    const firstNav = page.getByRole('navigation',{name:'Shop pagination'})
    assert.equal(await firstNav.locator('a[aria-label^="Page "]').count(), count)
    await page.getByRole('link',{name:'Page '+count,exact:true}).click()
    await page.waitForURL(origin+'/shop/page/'+count)
    await page.getByRole('link',{name:'Page 1',exact:true}).waitFor()
    if (enabled) {
      const expected = catalog.get(count).map(p => p.path)
      assert.deepEqual(await page.locator('.product-card a.card-link').evaluateAll(links=>links.map(a=>a.getAttribute('href'))),expected)
    }
    await page.getByRole('link',{name:'Page 1',exact:true}).click()
    await page.getByRole('link',{name:'Next page'}).click()
    await page.waitForURL('**/shop/page/2')
    await page.getByRole('link',{name:'Previous page'}).waitFor()
    await page.goto(origin+'/shop/page/2?'+campaign)
    await page.getByRole('link',{name:'Page 2',exact:true}).waitFor()
    assert.equal(page.url(),origin+'/shop/page/2?'+campaign)
    assert.match(await page.locator('meta[name=robots]').getAttribute('content'),/^index/)
    if (enabled) {
      assert.deepEqual(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('southwestCampaign'))),Object.fromEntries(new URLSearchParams(campaign)))
    }
    await page.goto(origin+'/shop/page/2')
    await page.reload()
    await page.getByRole('link',{name:'Previous page'}).waitFor()
    assert.equal(await page.locator('h1').count(),1)
    assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'),'https://southwest.lk/shop/page/2')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    if (!enabled) {
      const link=page.locator('a[href^="/product/"]').first()
      await link.click()
      await page.locator('[data-static-product-preview] h1').waitFor()
    } else {
      assert.equal(await page.locator('[data-static-listing-preview]').count(),0)
      assert.equal(await page.locator('.product-card').count(),records.length)
      assert.ok(params.some(p=>p.get('catalogPage')==='2'))
      const cardLink = page.locator('.product-card a.card-link').first()
      const expectedHref = await cardLink.getAttribute('href')
      assert.equal(expectedHref,paths[0])
      const popupPromise=page.context().waitForEvent('page')
      await cardLink.click({button:'middle'})
      const popup=await popupPromise
      await popup.waitForURL(origin+expectedHref)
      await popup.close()
      await page.getByRole('link',{name:'Previous page'}).click()
      await page.waitForURL(origin+'/shop')
      await page.locator('.product-card').first().waitFor()
      await page.goBack()
      await page.waitForURL(origin+'/shop/page/2')
      await page.getByRole('link',{name:'Previous page'}).waitFor()
      await page.goForward()
      await page.getByRole('link',{name:'Next page'}).waitFor()
      await page.locator('.sort-control select').selectOption('price_asc')
      await page.getByRole('button',{name:'Load More'}).click()
      await page.waitForFunction(()=>!document.querySelector('.load-more-button'))
      assert.ok(params.some(p=>p.get('sort')==='price_asc' && p.get('cursor')==='next'))
      for (const [query, apiKey] of [['brand','brandIds'],['category','categoryIds']]) {
        await page.goto(origin+'/shop?'+query+'=2')
        await page.locator('.product-card').first().waitFor()
        assert.ok(params.some(p=>p.get(apiKey)==='2' && !p.has('catalogPage')))
        assert.match(await page.locator('meta[name=robots]').getAttribute('content'), /noindex/)
      }
    }
    await page.close()
  }
})
