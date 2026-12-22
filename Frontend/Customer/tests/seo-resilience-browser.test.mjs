import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'

const enabled = process.env.SEO_RESILIENCE_REQUIRED === '1'
const dist = process.env.SEO_RESILIENCE_DIST
const chrome = process.env.CHROME_BIN
const php = process.env.SEO_TEST_PHP_CGI
const site = 'https://southwest.lk'
const category = '/category/lightning-cables'
const brand = '/brand/fixture-brand'
const product = '/product/fixture-cable-1-6494822f-0ea2-477d-881c-000000000001'
const routes = {
  [category]: 'landing-category-lightning-cables--1.html',
  [brand]: 'landing-brand-fixture-brand--1.html',
  [brand + '/page/2']: 'landing-brand-fixture-brand--2.html',
  '/shop': 'shop.html',
  '/shop/page/2': 'shop-page-2.html',
  '/offers': 'offers.html',
  '/categories': 'categories.html',
  '/brands': 'brands.html',
  '/about': 'about.html',
  '/': 'index.html',
  [product]: product.slice(1) + '.html',
}
const exec = promisify(execFile)
const extract = (html, id) => JSON.parse(html.match(new RegExp(`id="${id}" type="application/json">([\\s\\S]*?)</script>`))[1])

test('required Chromium discovery resilience release matrix', { skip: !enabled, timeout: 120000 }, async t => {
  assert.ok(dist && chrome && php, 'Set SEO_RESILIENCE_DIST, CHROME_BIN and SEO_TEST_PHP_CGI')
  const read = name => readFile(join(dist, name), 'utf8')
  const categoryHtml = await read(routes[category])
  const [entity, total, paths] = extract(categoryHtml, 'southwest-landing-state')
  assert.equal(total, 8, 'Use the Lightning Cables release fixture')
  const products = await Promise.all(paths.map(async path => extract(await read(path.slice(1) + '.html'), 'southwest-product-data').product))
  const payload = {success:true,entity,data:products,related:[],pagination:{totalProducts:8,totalPages:1}}
  const mock = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url.includes('gateway-unavailable')) { response.writeHead(503).end('{"success":false}'); return }
    if (request.url.includes('/999?')) { response.writeHead(404).end('{"success":false}'); return }
    response.end(JSON.stringify(request.url.includes('/landings/') ? {...payload,entity:{...entity,description:'PHP fixture newer than build'}} : {success:true,data:[{...products[0],price:3990,discount_amount:300}]}))
  })
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
  t.after(() => mock.close())
  const browser = await chromium.launch({executablePath:chrome,args:['--disable-background-networking']})
  t.after(() => browser.close())

  async function gateway(file, path) {
    const {stdout} = await exec(php, [], {env:{...process.env, SCRIPT_FILENAME:join(dist, file),
      REDIRECT_STATUS:'200', GATEWAY_INTERFACE:'CGI/1.1', REQUEST_METHOD:'GET', REQUEST_URI:path, SW_PRODUCT_RESOLVER_LOOPBACK_PORT:String(mock.address().port)}})
    const [head, ...body] = stdout.split(/\r?\n\r?\n/)
    return {status:Number(head.match(/Status:\s*(\d+)/i)?.[1] ?? 200),body:body.join('\n\n'),
      headers:Object.fromEntries(head.split(/\r?\n/).filter(line => line.includes(':')).map(line => {
        const colon = line.indexOf(':')
        return [line.slice(0,colon).toLowerCase(),line.slice(colon+1).trim()]
      }))}
  }
  const dynamic = await gateway('landing-route.php', category)
  const filtered = await gateway('landing-route.php', category + '?sort=price_desc')
  const offers = await gateway('storefront-seo-route.php', '/offers')
  assert.equal(dynamic.status, 200)
  const unavailable = await gateway('landing-route.php', '/category/gateway-unavailable')
  assert.equal(unavailable.status,503)
  assert.equal(unavailable.headers['retry-after'],'60')
  assert.equal(unavailable.headers['x-robots-tag'],undefined)
  const outOfRange = await gateway('landing-route.php', category+'/page/999')
  assert.equal(outOfRange.status,404)
  assert.match(outOfRange.headers['x-robots-tag'],/noindex/)
  assert.doesNotMatch(dynamic.body, /southwest-landing-state/); // Serves the live-rendered branch
  assert.match(dynamic.body, /data-discovery-path="\/category\/lightning-cables"/)
  assert.equal(filtered.headers['x-robots-tag'], 'noindex')
  assert.match(offers.body, /Fixture Cable 1/)

  async function open(path,{ mode=403, javaScriptEnabled=true, document }={}) {
    const context=await browser.newContext({javaScriptEnabled,serviceWorkers:'block'})
    const page=await context.newPage()
    const writes=[]
    let failure=mode, timer, late
    let signalLate
    const waiting = new Promise(resolve => { signalLate = resolve })
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url())
      if(route.request().method()!=='GET'){writes.push(url.pathname); return route.abort()}
      if(route.request().resourceType()==='document'&&url.origin===site)
        return route.fulfill(document ?? {status:200,contentType:'text/html',body:await read(routes[url.pathname])})
      if(url.pathname.startsWith('/api/')){
        const primary=/\/landings\/(category|brand)\/[^/]+\/\d+$/.test(url.pathname)
        const headers={'access-control-allow-origin':'*'}
        if(primary && failure==='timeout'){
          await new Promise(resolve=>{ timer=setTimeout(resolve,16200) })
          return route.abort('timedout').catch(()=>{})
        }
        if(primary && failure==='network') return route.abort('connectionfailed')
        if(primary && failure==='cors') return route.fulfill({status:200,json:payload,headers:{'access-control-allow-origin':'https://different.invalid'}})
        if(primary && failure==='late404'){
          await new Promise(resolve => { late = resolve; signalLate() })
          return route.fulfill({status:404,json:{success:false},headers}).catch(()=>{})
        }
        if(primary && failure==='valid') return route.fulfill({json:payload,headers})
        if(primary && failure==='empty') return route.fulfill({json:{...payload,data:[],pagination:{totalProducts:0,totalPages:1}},headers})
        if(primary && failure==='malformed') return route.fulfill({json:{...payload,entity:{...entity,slug:'another-route'}},headers})
        if(primary && failure==='generic404') return route.fulfill({status:404,contentType:'text/html',body:'edge error',headers})
        if(url.pathname==='/api/store/products' && url.searchParams.has('catalogPage')){
          const shopPayload = {
            success:true,
            data:products.slice(0,3),
            pagination:{
              totalPages:2,
              hasMore:false,
              nextCursor:null
            }
          }

          if(failure==='shopValid')
            return route.fulfill({json:shopPayload,headers})

          if(failure==='shopInvalidCount')
            return route.fulfill({
              json:{
                ...shopPayload,
                pagination:{...shopPayload.pagination,totalPages:1}
              },
              headers
            })

          if(failure==='shopInvalidEmpty')
            return route.fulfill({
              json:{...shopPayload,data:[]},
              headers
            })

          if(failure==='shopInvalidHasMore')
            return route.fulfill({
              json:{
                ...shopPayload,
                pagination:{...shopPayload.pagination,hasMore:true}
              },
              headers
            })

          if(failure==='shopOutOfRange')
            return route.fulfill({
              json:{
                success:true,
                data:[],
                pagination:{hasMore:false,nextCursor:null}
              },
              headers
            })

          if(failure==='shopDelayed'){
            await new Promise(resolve=>{
              late=resolve
              signalLate()
            })
            return route.fulfill({json:shopPayload,headers}).catch(()=>{})
          }
        }

        if(failure==='variant404' && url.pathname==='/api/store/products') return route.fulfill({json:{success:true,data:[products[0]]},headers})
        if(failure==='variant404' && url.pathname.endsWith('/variants')) return route.fulfill({status:404,json:{success:false},headers})
        return route.fulfill({status:typeof failure==='number'?failure:403,json:{success:false},headers})
      }
      if(url.origin!==site || url.pathname.includes('meta-measurement')) return route.abort()
      try{return await route.fulfill({path:join(dist,url.pathname.slice(1))})}catch{return route.abort()}
    })
    const response=await page.goto(site+path,{waitUntil:'domcontentloaded'})
    return {page,response,writes,waiting,release(){late?.()},change(mode){failure=mode},close:async()=>{clearTimeout(timer);late?.();await context.close()}}
  }

  const head=page=>page.evaluate(()=>({robots:document.querySelector('meta[name=robots]')?.content,
    canonical:document.querySelector('link[rel=canonical]')?.href,title:document.title,
    heading:document.querySelector('main h1')?.textContent.trim(),
    description:document.querySelector('meta[name=description]')?.content,
    schema:JSON.parse(document.getElementById('southwest-jsonld-landing')?.textContent ?? 'null'),
    products:[...new Set([...document.querySelectorAll('main a[href^="/product/"]')].map(a=>a.getAttribute('href')))]}))
  for(const [name,options] of [['static',{}],['PHP',{document:dynamic}]]){
    const initial=await open(category,{...options,javaScriptEnabled:false})
    const expected=await head(initial.page)
    await initial.close()
    assert.equal(expected.products.length,8)
    await t.test(name+' preserves verified category through temporary failures', async()=>{
      const modes=name==='static'?[403,429,500,503,'network','cors','timeout','malformed','generic404']:[403]
      await Promise.all(modes.map(async mode=>{
        const run=await open(category,{...options,mode})
        try{
          assert.equal(run.response.status(),200)
          assert.equal(run.response.headers()['x-robots-tag'],undefined)
          await run.page.locator('#app[data-v-app] .discovery-fallback').waitFor()
          assert.deepEqual(await head(run.page),expected,String(mode))
          await run.page.getByRole('button',{name:'Retry',exact:true}).waitFor({timeout:24000}).catch(error => { throw new Error(String(mode), {cause:error}) })
          assert.deepEqual(await head(run.page),expected,String(mode))
          assert.equal(await run.page.getByRole('button',{name:/add to cart|buy now/i}).count(),0)
          assert.deepEqual(run.writes,[])
          if (mode === 403) console.log(JSON.stringify({fixture:name,status:run.response.status(),robots:expected.robots,
            canonical:expected.canonical,title:expected.title,heading:expected.heading,links:expected.products.length}))
        }finally{await run.close()}
      }))
    })
  }

  await t.test('independent ancillary failures, retry, and tracking query',async()=>{
    const run=await open(category+'?gclid=fixture')
    try{
      await run.page.getByRole('button',{name:'Retry',exact:true}).waitFor()
      run.change('valid')
      await run.page.getByRole('button',{name:'Retry',exact:true}).click()
      await run.page.locator('main .product-grid').waitFor()
      assert.equal((await head(run.page)).products.length,8)
      assert.equal((await head(run.page)).canonical,site+category)
    }finally{await run.close()}
  })

  await t.test('authoritative missing, retired, empty and intentional filtered policies',async()=>{
    for(const mode of [404,410,'empty']){
      const run=await open(category,{mode})
      try{
        if(mode==='empty') await run.page.getByRole('heading',{name:'No products available'}).waitFor()
        else await run.page.getByText('Page not found',{exact:true}).first().waitFor()
        assert.equal((await head(run.page)).robots,'noindex, nofollow')
        assert.equal((await head(run.page)).products.length,0)
        if(mode!=='empty') assert.equal((await head(run.page)).canonical,undefined)
      }finally{await run.close()}
    }
    const run=await open(category+'?sort=price_desc',{document:filtered})
    try{
      await run.page.getByText('This collection is temporarily unavailable.',{exact:true}).waitFor()
      assert.equal(run.response.headers()['x-robots-tag'],'noindex')
      assert.equal((await head(run.page)).robots,'noindex, nofollow')
      assert.equal((await head(run.page)).products.length,0)
    }finally{await run.close()}
  })

  await t.test('brand, numbered landing, Shop, Offers and directories retain discovery',async()=>{
    for(const path of [brand,brand+'/page/2','/shop','/shop/page/2','/offers','/categories','/brands']){
      const run=await open(path,{document:path==='/offers'?offers:undefined})
      try{
        await run.page.getByRole('button',{name:'Retry',exact:true}).waitFor()
        assert.equal((await head(run.page)).canonical,site+path)
        const selector=path==='/categories'?'a[href^="/category/"]':path==='/brands'?'a[href^="/brand/"]':'a[href^="/product/"]'
        assert.ok(await run.page.locator('.discovery-fallback '+selector).count(),path)
        if(path.endsWith('/page/2')) assert.ok(await run.page.locator('.discovery-fallback a[rel=prev]').count())
        assert.deepEqual(run.writes,[])
      }finally{await run.close()}
    }
  })

  await t.test('Back navigation keeps the verified route projection and never shows it on another route',async()=>{
    const run=await open(category,{mode:'valid'})
    try{
      await run.page.locator('main .product-grid').waitFor()
      await run.page.locator('main [aria-label="Breadcrumb"]').getByRole('link',{name:'Categories',exact:true}).click()
      await run.page.waitForURL('**/categories')
      assert.equal(await run.page.locator('main a[href^="/product/"]').count(),0)
      run.change(403)
      await run.page.goBack()
      await run.page.getByRole('button',{name:'Retry',exact:true}).waitFor()
      assert.equal((await head(run.page)).products.length,8)
      assert.equal((await head(run.page)).canonical,site+category)
    }finally{await run.close()}
  })

  await t.test('late response from a previous query cannot overwrite current route',async()=>{
    const run=await open(category,{mode:'valid'})
    try {
      await run.page.locator('main .product-grid').waitFor()
      run.change('late404')
      await run.page.locator('main .sort-control select').selectOption('price_desc')
      await run.waiting
      run.change('valid')
      await run.page.goBack()
      await run.page.locator('main .product-grid').waitFor()
      run.release()
      await run.page.waitForTimeout(250)
      const result = await head(run.page)
      assert.equal(result.robots,'index, follow')
      assert.equal(result.canonical,site+category)
      assert.equal(result.products.length,8)
    }finally{await run.close()}
  })

  await t.test('Shop rejects inconsistent numbered responses and preserves discovery',async()=>{
    const path='/shop/page/2'
    const initial=await open(path,{javaScriptEnabled:false})
    const expected=await head(initial.page)
    await initial.close()

    assert.ok(expected.products.length>0)

    for(const mode of [
      'shopInvalidCount',
      'shopInvalidEmpty',
      'shopInvalidHasMore'
    ]){
      const run=await open(path,{mode})
      try{
        await run.page.getByRole('button',{name:'Retry',exact:true}).waitFor()
        assert.deepEqual(await head(run.page),expected,mode)
        assert.equal(await run.page.locator('main .product-grid').count(),0)
        assert.equal(await run.page.getByRole('button',{name:/add to cart|buy now/i}).count(),0)
        assert.deepEqual(run.writes,[])
      }finally{await run.close()}
    }
  })

  await t.test('Shop accepts valid numbered response after retry',async()=>{
    const run=await open('/shop/page/2',{mode:'shopInvalidCount'})
    try{
      await run.page.getByRole('button',{name:'Retry',exact:true}).waitFor()
      run.change('shopValid')
      await run.page.getByRole('button',{name:'Retry',exact:true}).click()
      await run.page.locator('main .product-grid').waitFor()
      await run.page.getByText('Page 2 of 2',{exact:true}).waitFor()

      assert.equal((await head(run.page)).canonical,site+'/shop/page/2')
      assert.equal((await head(run.page)).robots,'index, follow')
      assert.equal((await head(run.page)).products.length,3)
      assert.equal(await run.page.locator('.discovery-fallback').count(),0)
      assert.deepEqual(run.writes,[])
    }finally{await run.close()}
  })

  await t.test('Shop authoritative out-of-range response removes discovery',async()=>{
    const run=await open('/shop/page/2',{mode:'shopOutOfRange'})
    try{
      await run.page.getByRole('button',{name:'Try again',exact:true}).waitFor()
      const result=await head(run.page)
      assert.equal(result.robots,'noindex, nofollow')
      assert.equal(result.canonical,undefined)
      assert.equal(result.products.length,0)
      assert.equal(await run.page.locator('.discovery-fallback').count(),0)
      assert.deepEqual(run.writes,[])
    }finally{await run.close()}
  })

  await t.test('Shop tracking-query change does not strand an active request',async()=>{
    const run=await open('/shop/page/2',{mode:'shopDelayed'})
    try{
      await run.waiting

      await run.page.evaluate(()=>{
        history.pushState(
          history.state,
          '',
          '/shop/page/2?utm_source=fixture&gclid=test'
        )
        window.dispatchEvent(new PopStateEvent('popstate',{
          state:history.state
        }))
      })

      await run.page.waitForURL('**/shop/page/2?utm_source=fixture&gclid=test')
      run.release()

      await run.page.locator('main .product-grid').waitFor()
      await run.page.getByText('Page 2 of 2',{exact:true}).waitFor()

      const result=await head(run.page)
      assert.equal(result.canonical,site+'/shop/page/2')
      assert.equal(result.robots,'index, follow')
      assert.equal(result.products.length,3)
      assert.equal(await run.page.getByText('Loading products...',{exact:true}).count(),0)
      assert.deepEqual(run.writes,[])
    }finally{await run.close()}
  })

  await t.test('wrong-route snapshot is rejected and untrusted link schemes are dropped',async()=>{
    const foreign=await open(category,{document:{status:200,contentType:'text/html',
      body:categoryHtml.replace('data-discovery-path="/category/lightning-cables"','data-discovery-path="/category/foreign"')}})
    try{
      await foreign.page.getByText('This collection is temporarily unavailable.',{exact:true}).waitFor()
      assert.equal(await foreign.page.locator('.discovery-fallback').count(),0)
    }finally{await foreign.close()}
    const injected=await open(category,{document:{status:200,contentType:'text/html',
      body:categoryHtml.replace('</main>','<a href="javascript:alert(1)">unsafe link</a></main>')}})
    try{
      await injected.page.getByRole('button',{name:'Retry',exact:true}).waitFor()
      assert.equal(await injected.page.getByText('unsafe link',{exact:true}).count(),0)
      assert.equal((await head(injected.page)).products.length,8)
    }finally{await injected.close()}
  })

  await t.test('home, About and variant indexing controls',async()=>{
    for(const path of ['/','/about']){
      const run=await open(path)
      try {
        await run.page.locator('#app[data-v-app] main h1').waitFor()
        assert.equal((await head(run.page)).robots,'index, follow')
        assert.equal((await head(run.page)).canonical,site+path)
      }finally{await run.close()}
    }
    const variant=await read('product-variants/'+product.split('/').at(-1)+'/101.html')
    const run=await open(product+'?variant=101',{document:{status:200,contentType:'text/html',body:variant}})
    try {
      await run.page.getByText('Live price and availability are temporarily unavailable',{exact:true}).waitFor()
      assert.equal((await head(run.page)).robots,'noindex, nofollow')
      assert.equal((await head(run.page)).canonical,site+product)
      assert.equal(await run.page.locator('#southwest-jsonld-product').count(),0)
    }finally{await run.close()}
  })

  await t.test('secondary variants 404 preserves product and disables purchasing',async()=>{
    const run=await open(product,{mode:'variant404'})
    try{
      await run.page.getByText('Live price and availability are temporarily unavailable',{exact:true}).waitFor()
      assert.equal((await head(run.page)).canonical,site+product)
      assert.equal((await head(run.page)).robots,'index, follow')
      for(const label of ['Buy Now','Add to Cart']) assert.ok(await run.page.getByRole('button',{name:label,exact:true}).isDisabled())
      assert.equal(await run.page.locator('.payment-amount').count(),0)
      assert.deepEqual(run.writes,[])
    }finally{await run.close()}
  })
})
