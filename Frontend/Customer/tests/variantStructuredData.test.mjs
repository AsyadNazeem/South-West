import test from 'node:test'
import assert from 'node:assert/strict'
import { productSchema } from '../src/utils/structuredData.js'

const path = '/product/lamp-123e4567-e89b-12d3-a456-426614174000'
const url = 'https://southwest.lk' + path
const image = 'https://cdn.southwest.lk/lamp.webp'
const product = { id: 12, item_name: 'Lamp', item_code: 'PARENT', condition: 'New', brand: 'Brand' }
const a = { id: '9007199254740993', variant_sku: 'A', variant_name: 'Red', colors: ['Red'], selling_price: 1000, available_quantity: 2 }
const b = { id: 2, variant_sku: 'B', variant_name: 'Blue', colors: ['Blue'], selling_price: 2000, available_quantity: 0 }

test('exact variant identity and offer URL preserve BIGINT precision', () => {
  const schema = productSchema(product, path, image, a, [a,b])
  assert.equal(schema.sku, 'A')
  assert.equal(schema.name, 'Lamp (Red)')
  assert.equal(schema.url, url + '?variant=' + a.id)
  assert.equal(schema.offers.url, schema.url)
  assert.equal(schema.offers.price, '1000.00')
  assert.equal(schema.offers.itemCondition, 'https://schema.org/NewCondition')
  assert.equal(schema.color, 'Red')
  assert.equal(schema.inProductGroupWithID, 'sw-p-12')
  assert.equal(schema.isVariantOf.productGroupID, 'sw-p-12')
  assert.deepEqual(schema.isVariantOf.variesBy, ['https://schema.org/color'])
})
test('out of stock variant shares group but retains its own identity', () => {
  const schema = productSchema(product, path, image, b, [a,b])
  assert.equal(schema.sku, 'B')
  assert.equal(schema.offers.price, '2000.00')
  assert.equal(schema.offers.availability, 'https://schema.org/OutOfStock')
  assert.equal(schema.isVariantOf['@id'], url + '#product-group')
})
test('single variant has no group and missing SKU does not inherit parent SKU', () => {
  const v = {...a, variant_sku: undefined}
  const schema = productSchema(product, path, image, v, [v])
  assert.equal(schema.sku, undefined)
  assert.equal(schema.isVariantOf, undefined)
})
test('technical differences do not become invented size or group dimensions', () => {
  const x = {...a, colors: [], attributes: {Capacity:'256 GB'}}
  const y = {...b, colors: [], attributes: {Capacity:'512 GB'}}
  const schema = productSchema(product, path, image, x, [x,y])
  assert.equal(schema.size, undefined)
  assert.equal(schema.isVariantOf, undefined)
})
test('ambiguous group dimensions and duplicate SKUs are omitted', () => {
  for (const y of [{...b, colors:['Red']}, {...b, variant_sku:'A'}]) {
    assert.equal(productSchema(product, path, image, a, [a,y]).isVariantOf, undefined)
  }
})
test('inactive, foreign, duplicate and malformed selected identities are rejected', () => {
  const inactive = {...a, is_active: 0}
  for (const [selected, list] of [[inactive,[inactive]], [a,[b]], [a,[a,a]], [{...a,id:'01'},undefined]]) {
    assert.equal(productSchema(product, path, image, selected, list), null)
  }
})
test('unverified identifiers and condition are not invented', () => {
  const schema = productSchema({...product, condition:'Unknown'}, path, image, a, [a])
  assert.equal(schema.gtin, undefined)
  assert.equal(schema.mpn, undefined)
  assert.equal(schema.offers.itemCondition, undefined)
})
