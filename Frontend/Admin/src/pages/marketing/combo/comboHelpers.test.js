import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogImage, eligible, imageError, move, savingsPercent, selectionsFor } from './comboHelpers.js'

const variant = (variant_id, options = {}) => ({
  variant_id, is_enabled: true, variant: { item_id: '10', is_active: true }, ...options
})

test('preview chooses only enabled, owned, active variants and prefers the default', () => {
  const component = { id: '1', item_id: '10', item: { is_active: true }, eligibleVariants: [
    variant('1', { variant: { item_id: '99', is_active: true } }),
    variant('2', { is_enabled: false }), variant('3', { variant: { item_id: '10', is_active: false } }),
    variant('4'), variant('5', { variant: { item_id: 10, is_active: true, is_default: true } })
  ] }
  assert.deepEqual(eligible(component).map(row => row.variant_id), ['4', '5'])
  assert.deepEqual(selectionsFor([component], { 1: '3' }), [{ component_id: '1', variant_id: '5' }])
  assert.deepEqual(selectionsFor([component], { 1: 4 }), [{ component_id: '1', variant_id: '4' }])
  assert.deepEqual(selectionsFor([{ ...component, item: { is_active: false } }]), [])
})

test('reordering preserves component identity and never mutates its input', () => {
  const components = [{ id: 1 }, { id: 2 }, { id: 3 }]
  assert.deepEqual(move(components, 0, 2).map(row => row.id), [2, 3, 1])
  assert.deepEqual(components.map(row => row.id), [1, 2, 3])
  assert.equal(move(components, 2, 1), components)
})

test('savings use only positive server comparison and savings', () => {
  assert.equal(savingsPercent({ standalone_comparison_price: '9000.00', savings: '2000.00' }), '22.2%')
  assert.equal(savingsPercent({ standalone_comparison_price: null, savings: '2000.00' }), null)
  assert.equal(savingsPercent({ standalone_comparison_price: '9000.00', savings: null }), null)
})

test('image upload and catalogue preview limit accepted formats and URLs', () => {
  assert.equal(imageError({ type: 'image/png', size: 5 * 1024 * 1024 }), '')
  assert.match(imageError({ type: 'image/jpeg', size: 5 * 1024 * 1024 + 1 }), /5 MiB/)
  assert.match(imageError({ type: 'image/webp', size: 320 }), /JPG or PNG/)
  assert.equal(catalogImage({ images: [{ file_path: 'items/picture.webp' }] }, 'http://localhost:5000/api'), 'http://localhost:5000/uploads/items/picture.webp')
  assert.equal(catalogImage({ images: [{ url: 'javascript:alert(1)' }] }), null)
})
