import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogPages, renderShop } from '../scripts/shopPages.mjs'
import { shopPath, parseShopPage, numberedShopPages } from '../src/utils/shopPagination.js'
const item = n => ({slug:'lamp', public_id:'00000000-0000-0000-0000-'+String(n).padStart(12,'0'), item_name:'Lamp <script>'})
const catalog = n => Array.from({length:n},(_,i)=>item(i+1))
const shell = '<html><head><title>Store</title></head><body><div id="app"></div></body></html>'
test('Shop boundaries, canonical routes and literal page parsing',()=>{
  for (const n of ['',0,-1,1.5,'abc','02','2,2',5001,'99999999999']) assert.equal(parseShopPage(n),null)
  assert.equal(shopPath(1),'/shop')
  assert.equal(shopPath(2),'/shop/page/2')
  for(const [n,last] of [[0,0],[1,1],[20,20],[21,1],[40,20],[41,1]]) {
    const pages = catalogPages(catalog(n))
    assert.equal(pages.length, Math.max(1,Math.ceil(n/20)))
    assert.equal(pages.at(-1).length,last)
  }
})
test('catalog mutations preserve a unique deterministic listing sequence',()=>{
  const records = catalog(21)
  const expected = catalogPages(records)
  assert.deepEqual(catalogPages([...records.reverse(),item(1)]),expected)
  assert.equal(catalogPages([...records.slice(1),{...item(22),is_active:0}]).length,1)
  assert.throws(()=>catalogPages([item(1),{...item(1),slug:'other'}]),/Conflicting/)
})
test('each listing escapes text and exposes its own links and metadata',()=>{
  const html = renderShop(shell,[item(21)],2,2)
  assert.ok(html.includes('href="https://southwest.lk/shop/page/2"'))
  assert.ok(html.includes('rel="prev" href="/shop"'))
  assert.doesNotMatch(html,/rel="next"|Lamp <script>/)
  assert.match(html,/Lamp &lt;script&gt;/)
  assert.ok(html.includes('href="/product/lamp-'))
  assert.equal(html.match(/<h1>/g).length,1)
})

test('all current pages are linked and larger catalogs have bounded navigation', () => {
  assert.deepEqual(numberedShopPages(1, 12), Array.from({length:12}, (_,i)=>i+1))
  const blocks = numberedShopPages(1, 5000)
  assert.ok(blocks.length < 150)
  const reachable = new Set(blocks.flatMap(page => numberedShopPages(page, 5000)))
  assert.equal(reachable.size, 5000)
})
