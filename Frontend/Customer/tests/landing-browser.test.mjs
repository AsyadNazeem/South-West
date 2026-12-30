import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright-core'
const file = path=>new URL('../dist/'+path,import.meta.url)
test('landing hydration, numbered navigation, history, filtering and temporary failure', {skip:!process.env.CHROME_BIN}, async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN})
  t.after(()=>browser.close())
  const inventory=JSON.parse(await readFile(file('landing-inventory.json')))
  let entity
  for (const e of inventory.data) {
    const text=await readFile(file('landing-'+e.kind+'-'+e.slug+'--1.html'),'utf8')
    if(text.includes('rel="next"')) {entity=e; break}
  }
  assert.ok(entity)
  const path='/'+entity.kind+'/'+entity.slug
  const pages=[]
  for (const n of [1,2]) {
    const html=await readFile(file('landing-'+entity.kind+'-'+entity.slug+'--'+n+'.html'),'utf8')
    const [,total,paths]=JSON.parse(html.match(/id="southwest-landing-state" type="application\/json">(.*?)<\/script>/s)[1])
    const products=await Promise.all(paths.map(async p=>JSON.parse((await readFile(file(p.slice(1)+'.html'),'utf8')).match(/id="southwest-product-data" type="application\/json">(.*?)<\/script>/s)[1]).product))
    pages.push({html,response:{success:true,entity,related:[],data:products,pagination:{totalProducts:total,totalPages:Math.ceil(total/20)}}})
  }
  for(const width of [375,1280,1600]) {
    const page=await browser.newPage({viewport:{width,height:820}})
    let outage=false
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.pathname.startsWith('/assets/')) return route.fulfill({path:file(url.pathname.slice(1)).pathname})
      if(url.pathname.endsWith('/filters') && url.pathname.includes('/store/landings/')) return route.fulfill({json:{success:true,data:{totalProducts:pages[0].response.pagination.totalProducts,minPrice:100,maxPrice:2500,brands:[],categories:[],warranties:[],colors:[]}},headers:{'Access-Control-Allow-Origin':'*'}})
      if(url.pathname.includes('/store/landings/')) return route.fulfill({status:outage?503:200,json:pages[url.pathname.endsWith('/2')?1:0].response,headers:{'Access-Control-Allow-Origin':'*'}})
      if(route.request().resourceType()==='document') return route.fulfill({contentType:'text/html',body:pages[url.pathname.endsWith('/page/2')?1:0].html})
      return route.fulfill({json:{data:[]},headers:{'Access-Control-Allow-Origin':'*'}})
    })
    await page.goto('https://store.test'+path+'?gclid=click')
    await page.locator('main.landing h1').waitFor()
    const before=await page.title()
    await page.locator('main.landing a[rel=next]').click()
    await page.waitForFunction(()=>document.title.includes('Page 2'))
    assert.ok(page.url().endsWith('/page/2?gclid=click'))
    assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'),'https://southwest.lk'+path+'/page/2')
    await page.locator('main.landing .landing-sidebar .filters').waitFor({state:'attached'})
    assert.equal(await page.locator('main.landing .landing-sidebar .filters').count(),1)
    assert.equal(await page.locator('input[aria-label="Minimum price"]').getAttribute('min'),'100')
    assert.equal(await page.locator('input[aria-label="Maximum price"]').getAttribute('max'),'2500')
    assert.equal(await page.locator('main.landing a[href^="/shop?"]').count(),0)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.goBack()
    await page.waitForFunction(title=>document.title===title,before)
    outage=true
    await page.goto('https://store.test'+path+'/page/2?gclid=click')
    await page.getByRole('button',{name:'Retry',exact:true}).waitFor()
    assert.equal(await page.locator('meta[name=robots]').getAttribute('content'),'index, follow')
    assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'),'https://southwest.lk'+path+'/page/2')
    outage=false
    await page.goto('https://store.test'+path+'?gclid=click')
    await page.locator('main.landing .landing-toolbar').waitFor()
    if(width === 1600) {
      const columns=await page.locator('main.landing .product-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(/\s+/).length)
      assert.equal(columns,5)
    }
    const sortRequest=page.waitForRequest(r=>new URL(r.url()).searchParams.get('sort')==='price_desc' && new URL(r.url()).pathname.includes('/store/landings/'))
    await page.locator('main.landing .sort-control select').selectOption('price_desc')
    await sortRequest
    await page.waitForFunction(()=>document.querySelector('meta[name=robots]')?.content==='noindex, nofollow')
    assert.equal(new URL(page.url()).searchParams.get('gclid'),'click')
    assert.equal(new URL(page.url()).pathname,path)
    await page.close()
  }
})
