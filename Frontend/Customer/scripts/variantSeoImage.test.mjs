import test from 'node:test'
import assert from 'node:assert/strict'
import { variantSeoImage } from '../src/utils/variantSeoImage.js'

const url = 'https://api.southwest.lk/uploads/items/example.webp'

const product = {
  images: [
    { id: 12, url, is_active: true },
    { id: 13, url, is_active: false }
  ]
}

test('returns the verified active gallery image', () => {
  assert.equal(
    variantSeoImage(product, { verified_image_id: '12' }),
    url
  )
})

test('unassigned variant returns null', () => {
  assert.equal(variantSeoImage(product, {}), null)
})

test('missing image returns null', () => {
  assert.equal(
    variantSeoImage(product, { verified_image_id: 99 }),
    null
  )
})

test('inactive image rejected', () => {
  assert.equal(
    variantSeoImage(product, { verified_image_id: 13 }),
    null
  )
})

test('duplicate image identity rejected', () => {
  assert.equal(
    variantSeoImage({
      images: [product.images[0], product.images[0]]
    }, { verified_image_id: 12 }),
    null
  )
})

test('external image rejected', () => {
  assert.equal(
    variantSeoImage({
      images: [{ id: 12, url: 'https://example.com/image.webp' }]
    }, { verified_image_id: 12 }),
    null
  )
})

test('non-upload image rejected', () => {
  assert.equal(
    variantSeoImage({
      images: [{
        id: 12,
        url: 'https://api.southwest.lk/private/image.webp'
      }]
    }, { verified_image_id: 12 }),
    null
  )
})

test('missing gallery rejected', () => {
  assert.equal(
    variantSeoImage({}, { verified_image_id: 12 }),
    null
  )
})
