import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {landingPath,landingView} from '../src/utils/landingPage.js'
import {writeLandings,groupLandings,landingMarker} from '../scripts/landingPages.mjs'
const parent={kind:'category',id:'1',name:'Audio',slug:'audio',ancestors:[]}
const child={...parent,id:'2',name:'Headphones',slug:'headphones',ancestors:['1']}
const brand={...parent,kind:'brand',name:'Écran <Pro>',slug:'ecran',image_url:'brands/logo.png'}
const empty={...brand,id:'3',name:'Other',slug:'other'}
const inventory={success:true,count:4,data:[brand,parent,child,empty]}
const products=Array.from({length:21},(_,i)=>{
  const public_id='00000000-0000-0000-0000-'+String(i).padStart(12,'0')
  return {public_id,slug:'lamp',path:'/product/lamp-'+public_id,item_name:'Lamp & '+i,category_id:2,brand_id:1}
})
test('hierarchy, empty pages, deterministic page boundaries, safe metadata and real anchors',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sw-landings-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const shell='<html><head>'+landingMarker+'<title>Store</title></head><body><div id="app"></div></body></html>'
  const paths=await writeLandings(shell,inventory,[...products].reverse(),new Map(),dir,'https://api.southwest.lk')
  assert.deepEqual(paths,['/brand/ecran','/category/audio','/category/headphones'])
  const html=await readFile(join(dir,'landing-brand-ecran--2.html'),'utf8')
  const view=landingView(brand,2,21,products.slice(20),'https://api.southwest.lk')
  assert.equal(view.image,'https://api.southwest.lk/uploads/brands/logo.png')
  assert.ok(html.includes('href="/brand/ecran"') && html.includes('&lt;Pro&gt;'))
  assert.deepEqual(JSON.parse(html.match(/id="southwest-jsonld-landing" type="application\/ld\+json">(.*?)</)[1]),view.schema)
  assert.match(await readFile(join(dir,'landing-brand-other--1.html'),'utf8'),/noindex, nofollow/)
  assert.match(await readFile(join(dir,'categories.html'),'utf8'),/href="\/category\/headphones"/)
  assert.throws(()=>groupLandings({...inventory,count:3},products),/Incomplete/)
  assert.throws(()=>groupLandings({...inventory,data:[brand,parent,{...child,ancestors:['2']},empty]},products),/hierarchy/)
  for (const slug of ['../','UPPER','x--y','a?x','a/b']) assert.throws(()=>landingPath({...brand,slug}))
})
