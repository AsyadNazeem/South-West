import { test } from 'node:test'
import assert from 'node:assert/strict'
import { comboComparison, comboListingQuery, comboPrice } from '../src/utils/comboCatalogue.js'

test('listing query accepts supported URL state and normalizes invalid values', () => {
  assert.deepEqual(comboListingQuery({ q: ' optics ', p: '12', sort: 'price-asc' }),
    { search: 'optics', page: 12, sort: 'price-asc' })
  assert.deepEqual(comboListingQuery({ q: ['multi'], p: '1000', sort: 'other' }),
    { search: '', page: 1, sort: 'newest' })
})

test('card uses the lowest fulfillable price and clearly labels a range', () => {
  assert.equal(comboPrice({ available: true, available_from_price: '6000.00', available_maximum_price: '6000.00' }), 'Rs. 6,000.00')
  assert.equal(comboPrice({ available: true, minimum_configured_price: '5000.00',
    available_from_price: '6000.00', available_maximum_price: '7000.00' }), 'From Rs. 6,000.00')
  assert.equal(comboPrice({ available: false, minimum_configured_price: '5000.00',
    maximum_configured_price: '5000.00' }), 'Rs. 5,000.00')
})

test('card only displays a standalone comparison when savings are reliable', () => {
  assert.equal(comboComparison({ available: true }), null)
  const prices = { standalone_comparison_price: '9000.00', savings_amount: '3000.00' }
  assert.equal(comboComparison({ available: false, ...prices }), null)
  assert.deepEqual(comboComparison({ available: true, ...prices }), {
    reference: 'Rs. 9,000.00', savings: 'Save Rs. 3,000.00'
  })
})
