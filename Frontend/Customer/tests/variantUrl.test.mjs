import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveVariantSelection } from '../src/utils/variantUrl.js'

const variants = [
  { id: 101, is_default: true, available_quantity: 3 },
  { id: 102, available_quantity: 0, in_stock: false },
  { id: '9007199254740993', available_quantity: 1 },
  { id: 103, is_active: false },
  { id: 104, is_active: 0 },
  { id: 105, is_active: '0' },
]

test('absent query preserves default selection', () => {
  assert.deepEqual(resolveVariantSelection(variants, undefined), { variant: variants[0], invalid: false })
})
test('explicit variant is selected even when out of stock', () => {
  assert.deepEqual(resolveVariantSelection(variants, '102'), { variant: variants[1], invalid: false })
})
test('large string IDs retain exact identity', () => {
  assert.deepEqual(resolveVariantSelection(variants, '9007199254740993'), { variant: variants[2], invalid: false })
})
test('invalid, inactive, foreign and ambiguous query values fall back', () => {
  for (const query of [null, '', '0', '-1', '0101', '1e2', '101 ', '999', '103', '104', '105', ['101', '102'], ['101', '101'], 101]) {
    assert.deepEqual(resolveVariantSelection(variants, query), { variant: variants[0], invalid: true })
  }
})
test('empty catalog and duplicate IDs are handled safely', () => {
  assert.deepEqual(resolveVariantSelection(null, '101'), { variant: null, invalid: true })
  assert.equal(resolveVariantSelection([variants[0], variants[0]], '101').invalid, true)
})
test('without explicit default the existing stock preference remains', () => {
  assert.equal(resolveVariantSelection(variants.slice(1), undefined).variant, variants[2])
})
