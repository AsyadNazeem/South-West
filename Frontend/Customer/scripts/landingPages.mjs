import { snapshotAttributes } from '../src/utils/discoverySnapshot.js'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {listingCards, catalogPages} from './shopPages.mjs'
import {landingPath,landingView} from '../src/utils/landingPage.js'
import {numberedShopPages} from '../src/utils/shopPagination.js'
import {SITE_ORIGIN} from '../src/utils/productSeo.js'
import {listingMeta} from '../src/router/listingMeta.js'
import {escapeHtml as esc, updateCanonical, updateMeta} from './htmlMeta.mjs'

export const landingMarker = '<meta name="southwest-landings" content="1">'
const link = (path,name,attrs='') => '<a '+attrs+' href="'+esc(path)+'">'+esc(name)+'</a>'
function documentFor(shell,meta,body,schema) {
  let html = updateCanonical(shell,SITE_ORIGIN+meta.path).replace(/<title>.*?<\/title>/s,()=>'<title>'+esc(meta.title)+'</title>')
  for (const [attr,key,value] of [['name','description',meta.description],['name','robots',meta.index?'index, follow':'noindex, nofollow'],
    ['property','og:title',meta.title],['property','og:description',meta.description],['property','og:url',SITE_ORIGIN+meta.path],
    ['property','og:image',meta.image],['name','twitter:image',meta.image],['name','twitter:title',meta.title],['name','twitter:description',meta.description]]) {
    html = updateMeta(html,attr,key,value)
  }
  if (schema) html=html.replace('</head>',()=>'<script id="southwest-jsonld-landing" type="application/ld+json">'+JSON.stringify(schema).replaceAll('<','\\u003c')+'</script></head>')
  if (!html.includes('<div id="app"></div>')) throw new Error('Missing landing mount point')
  const directory = meta.path === '/categories' || meta.path === '/brands'
  const content = directory
    ? '<main '+snapshotAttributes(meta.path)+'><div class="directory-container">'+body+'</div></main>'
    : '<main '+snapshotAttributes(meta.path)+' style="max-width:76rem;margin:auto;padding:1rem">'+body+'</main>'
  return html.replace('<div id="app"></div>',()=>'<div id="app">'+content+'</div>')
}

export function groupLandings(inventory,products) {
  if (!inventory.success || !Array.isArray(inventory.data) || inventory.count !== inventory.data.length) throw new Error('Incomplete landing inventory')
  const entities = inventory.data
  const byId = new Map(), groups = new Map()
  for (const entity of entities) {
    const key = entity.kind+':'+entity.id, path = landingPath(entity)
    if (!/^[1-9]\d*$/.test(entity.id) || !entity.name?.trim() || !Array.isArray(entity.ancestors) ||
        byId.has(key) || groups.has(path)) throw new Error('Invalid or duplicate landing entity')
    byId.set(key,entity)
    groups.set(path,[])
  }
  for (const entity of entities) {
    entity.ancestors.forEach((id,i)=>{
      const parent = byId.get('category:'+id)
      if (entity.kind !== 'category' || !parent || parent === entity || JSON.stringify(parent.ancestors)!==JSON.stringify(entity.ancestors.slice(0,i))) throw new Error('Invalid landing hierarchy')
    })
  }
  for (const product of catalogPages(products).flat()) {
    const brand=byId.get('brand:'+product.brand_id), category=byId.get('category:'+product.category_id)
    for (const entity of [brand,category,...(category?.ancestors || []).map(id=>byId.get('category:'+id))]) {
      if (entity) groups.get(landingPath(entity)).push(product)
    }
  }
  return {entities,groups,byId}
}

export async function writeLandings(shell,inventory,products,offers,dist,mediaOrigin) {
  const {entities,groups,byId}=groupLandings(inventory,products)
  const urls=[]
  for (const entity of entities) {
    const path=landingPath(entity), members=groups.get(path), pages=catalogPages(members)
    if (members.length) urls.push(path)
    for (const [i,items] of pages.entries()) {
      const page=i+1
      const view=landingView(entity,page,members.length,items,mediaOrigin)
      const related=entity.kind==='category' ? entities.filter(e=>e.kind==='category' && (e.id===entity.ancestors.at(-1) || e.ancestors.at(-1)===entity.id))
        : [...new Set(items.map(p=>byId.get('category:'+p.category_id)).filter(Boolean))]
      const nav=numberedShopPages(page,pages.length).map(n=>link(landingPath(entity,n),n,n===page?'aria-current="page"':''))
      if(i) nav.unshift(link(landingPath(entity,page-1),'Previous','rel="prev"'))
      if(page<pages.length) nav.push(link(landingPath(entity,page+1),'Next','rel="next"'))
      const body='<nav aria-label="Breadcrumb">'+view.crumbs.map(([name,url])=>link(url,name)).join(' / ')+'</nav><h1>'+esc(view.heading)+'</h1>'+
        (view.image?'<img width="96" alt="" src="'+esc(view.image)+'">':'')+'<p>'+esc(view.meta.description)+'</p><p>'+members.length+' products</p>'+
        '<nav aria-label="Related categories">'+related.map(e=>link(landingPath(e),e.name)).join(' · ')+'</nav>'+
        (items.length?'<ul style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:1rem">'+listingCards(items,offers)+'</ul>':'<p>No products are available in this collection.</p>')+
        '<nav aria-label="Pagination" style="display:flex;flex-wrap:wrap;gap:1rem">'+nav.join(' ')+'</nav>'
      await writeFile(join(dist,'landing-'+entity.kind+'-'+entity.slug+'--'+page+'.html'),documentFor(shell,view.meta,body,view.schema)
        .replace('</head>',()=>'<script id="southwest-landing-state" type="application/json">'+JSON.stringify([entity,members.length,items.map(p=>p.path)]).replaceAll('<','\\u003c')+'</script></head>'))
    }
  }
  for (const [kind,dir,label] of [['category','/categories','Categories'],['brand','/brands','Brands']]) {
    const links=entities.filter(e=>e.kind===kind).map(e=>'<li>'+link(landingPath(e),e.name)+'</li>').join('')
    const meta={...listingMeta[dir],path:dir,image:SITE_ORIGIN+'/SWShareImage.png'}
    await writeFile(join(dist,dir.slice(1)+'.html'),documentFor(shell,meta,'<nav>'+link('/','Home')+'</nav><h1>'+label+'</h1><p>'+esc(meta.description)+'</p><ul>'+links+'</ul>'))
  }
  await writeFile(join(dist,'landing-inventory.json'),JSON.stringify(inventory))
  return urls
}
