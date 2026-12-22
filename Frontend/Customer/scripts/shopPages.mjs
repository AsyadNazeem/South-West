import { snapshotAttributes } from '../src/utils/discoverySnapshot.js'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { listingMeta } from '../src/router/listingMeta.js'
import { SITE_ORIGIN, productPathFor } from '../src/utils/productSeo.js'
import { SHOP_PAGE_SIZE, shopPath, numberedShopPages } from '../src/utils/shopPagination.js'
import { escapeHtml, updateCanonical, updateMeta } from './htmlMeta.mjs'

export function catalogPages(products) {
  const unique = new Map()
  for (const product of products) {
    if ([false, 0, '0'].includes(product.is_active)) continue
    const path = productPathFor(product)
    if (!path) throw new Error('Invalid public product URL')
    const id = product.public_id.toLowerCase()
    if (unique.has(id) && productPathFor(unique.get(id)) !== path) throw new Error('Conflicting canonical URLs for one product')
    unique.set(id, product)
  }
  const ordered = [...unique.entries()].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(entry => entry[1])
  const count = Math.max(1, Math.ceil(ordered.length / SHOP_PAGE_SIZE))
  shopPath(count)
  return Array.from({length:count}, (_,i) => ordered.slice(i*SHOP_PAGE_SIZE,(i+1)*SHOP_PAGE_SIZE))
}

export function listingCards(products, offers) {
  return products.map(product => {
    const name = product.item_name || product.name || product.product_name
    if (!name) throw new Error('Missing catalog display name')
    const path = productPathFor(product)
    const schema = offers.get(path)
    const image = schema?.image ? '<img loading="lazy" width="96" height="96" style="object-fit:contain" src="'+escapeHtml(schema.image)+'" alt="'+escapeHtml(name)+'">' : ''
    const offer = schema?.offers
    const price = offer ? escapeHtml(offer.priceCurrency)+' '+escapeHtml(offer.price) : ''
    const stock = offer?.availability === 'https://schema.org/InStock' ? 'In stock' : offer?.availability === 'https://schema.org/OutOfStock' ? 'Out of stock' : ''
    return '<li><a href="'+escapeHtml(path)+'">'+image+'<span>'+escapeHtml(name)+'</span></a><p>'+[price,stock].filter(Boolean).join(' · ')+'</p></li>'
  }).join('\n')
}

export function renderShop(template, products, page, count, offers = new Map()) {
  const url = SITE_ORIGIN + shopPath(page)
  const meta = listingMeta['/shop']
  const title = page === 1 ? meta.title : 'Shop – Page ' + page + ' | South West Sri Lanka'
  const cards = listingCards(products, offers)
  const nav = []
  if (page > 1) nav.push('<a rel="prev" href="'+shopPath(page-1)+'">Previous page</a>')
  for (const number of numberedShopPages(page, count)) {
    nav.push('<a aria-label="Page '+number+'"'+(number === page ? ' aria-current="page"' : '')+' href="'+shopPath(number)+'">'+number+'</a>')
  }
  if (page < count) nav.push('<a rel="next" href="'+shopPath(page+1)+'">Next page</a>')
  const preview = '<main '+snapshotAttributes(shopPath(page))+' data-static-listing-preview style="max-width:70rem;margin:2rem auto;padding:1rem;overflow-wrap:anywhere"><nav aria-label="Breadcrumb"><a href="/">Home</a> / Shop</nav><h1>All Products'+(page===1?'':' – Page '+page)+'</h1><ul style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));gap:1rem;list-style:none;padding:0">'+cards+'</ul><nav aria-label="Shop pagination" style="display:flex;flex-wrap:wrap;gap:.75rem">'+nav.join(' ')+'</nav></main>'
  let html = updateCanonical(template,url).replace(/<title>.*?<\/title>/s,()=>'<title>'+escapeHtml(title)+'</title>')
  for (const [attr,key,value] of [['property','og:url',url],['property','og:title',title],['name','twitter:title',title],['name','description',meta.description],['property','og:description',meta.description],['name','twitter:description',meta.description],['name','robots','index, follow']]) html=updateMeta(html,attr,key,value)
  const marker='<div id="app"></div>'
  if (html.split(marker).length!==2) throw new Error('Missing listing mount point')
  return html.replace(marker,()=>'<div id="app">'+preview+'</div>')
}

export async function writeShopPages(template, products, dist, offers) {
  const pages = catalogPages(products)
  for (const [i,items] of pages.entries()) {
    await writeFile(resolve(dist,i===0?'shop.html':'shop-page-'+(i+1)+'.html'),renderShop(template,items,i+1,pages.length,offers))
  }
  console.log('Generated '+pages.length+' Shop listing pages.')
}
