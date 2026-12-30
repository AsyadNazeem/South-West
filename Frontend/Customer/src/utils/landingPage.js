import { SITE_ORIGIN, productPathFor } from './productSeo.js'
import { parseShopPage } from './shopPagination.js'

export function landingPath(entity, page = 1) {
  if (!['brand','category'].includes(entity.kind) || typeof entity.slug !== 'string' || entity.slug.length > 120 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entity.slug) || !parseShopPage(page)) throw new Error('Invalid landing identity')
  return '/' + entity.kind + '/' + entity.slug + (Number(page) === 1 ? '' : '/page/' + page)
}

export function directoryTarget(kind, entity) {
  return entity.slug ? landingPath({kind,slug:entity.slug}) : {path:'/shop',query:{[kind]:String(entity.id)}}
}

export function landingView(entity, page, total, products, mediaOrigin) {
  const path = landingPath(entity, page)
  const brand = entity.kind === 'brand'
  const dir = brand ? '/brands' : '/categories'
  const heading = entity.name + (brand ? ' Products' : '') + (page > 1 ? ' – Page ' + page : '')
  const title = entity.name + (brand ? ' Products' : '') + ' in Sri Lanka' + (page > 1 ? ' – Page ' + page : '') + ' | South West'
  const editorial = (entity.description || '').trim().replace(/\s+/g, ' ')
  const examples = [...new Set(products.map(product => product.item_name?.trim())
    .filter(name => name && name.length <= 70))].slice(0, 2)
  const introduction = 'Browse ' + entity.name + (brand ? ' products' : '') + ' at South West in Sri Lanka.'
  const description = examples.length
    ? introduction + ' Compare ' + examples.join(' and ') + '.'
    : editorial || introduction
  let image = ''
  if (entity.image_url && mediaOrigin) {
    try {
      const raw = entity.image_url.trim()
      if (!raw.startsWith('//')) {
        const relative = raw.replace(/^\/+/, '')
        const url = new URL(/^https?:\/\//i.test(raw) ? raw : '/'+(relative.startsWith('uploads/') ? relative : 'uploads/'+relative), mediaOrigin)
        if (url.origin === new URL(mediaOrigin).origin && url.pathname.startsWith('/uploads/') && !url.username && !url.password) image = url.href
      }
    } catch {
      // Invalid legacy media must not suppress an otherwise valid collection.
    }
  }
  const crumbs = [['Home','/'],[brand ? 'Brands' : 'Categories',dir],[entity.name,landingPath(entity)]]
  if (page > 1) crumbs.push(['Page ' + page,path])
  const schema = {'@context':'https://schema.org','@type':'CollectionPage',name:heading,url:SITE_ORIGIN+path,
    breadcrumb:{'@type':'BreadcrumbList',itemListElement:crumbs.map(([name,link],i)=>({'@type':'ListItem',position:i+1,name,item:SITE_ORIGIN+link}))},
    mainEntity:{'@type':'ItemList',itemListElement:products.map((p,i)=>({'@type':'ListItem',position:i+1,url:SITE_ORIGIN+productPathFor(p),name:p.item_name}))}}
  return {heading,crumbs,schema, image, meta:{title,description,path,index:total>0,image:image || SITE_ORIGIN+'/SWShareImage.png'}}
}
