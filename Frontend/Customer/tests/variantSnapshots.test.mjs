import test from 'node:test'
import assert from 'node:assert/strict'
import { variantSnapshotEntries } from '../scripts/variantSnapshots.mjs'
const product = { path: '/product/test-123e4567-e89b-12d3-a456-426614174000' }
test('explicit snapshots preserve exact IDs, including single variants and out of stock', () => {
  const variant = { id: '9007199254740993', in_stock: false }
  assert.deepEqual(variantSnapshotEntries(product, [variant]), [{ variant, file: 'product-variants/test-123e4567-e89b-12d3-a456-426614174000/9007199254740993.html' }])
})
test('inactive variants do not get snapshots', () => {
  assert.deepEqual(variantSnapshotEntries(product, [false, 0, '0'].map(is_active => ({ id: 1, is_active }))), [])
})
test('ambiguous and unsafe IDs fail closed', () => {
  for (const variants of [[{id:1},{id:'1'}], [{id:'../1'}], [{id:9007199254740992}], [{id:'01'}], [{id:null}]]) assert.throws(() => variantSnapshotEntries(product, variants))
})
test('missing inventory and unsafe parent paths fail closed', () => {
  assert.throws(() => variantSnapshotEntries(product, null))
  assert.throws(() => variantSnapshotEntries({path:'/product/../x'}, [{id:1}]))
})
