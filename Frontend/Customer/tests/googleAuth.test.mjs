import test from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveGoogleAuthStartUrl,
  getGoogleAuthErrorMessage,
} from '../src/utils/googleAuth.js'

const production =
  'https://api.southwest.lk/api/customer-auth/google'

test('accepts the production OAuth start URL', () => {
  assert.equal(resolveGoogleAuthStartUrl(production), production)
})

test('rejects the incorrect storefront origin', () => {
  assert.equal(resolveGoogleAuthStartUrl(
    'https://southwest.lk/api/customer-auth/google'
  ), '')
})

test('rejects missing configuration', () => {
  for (const value of [undefined, null, '', ' ']) {
    assert.equal(resolveGoogleAuthStartUrl(value), '')
  }
})

test('rejects invalid and unexpected URLs', () => {
  for (const value of [
    'javascript:alert(1)',
    '//api.southwest.lk/api/customer-auth/google',
    'https://example.com/api/customer-auth/google',
    'http://api.southwest.lk/api/customer-auth/google',
    production + '?redirect=https://example.com',
    production + '#fragment',
    production + '/callback',
    'https://user:pass@api.southwest.lk/api/customer-auth/google',
  ]) {
    assert.equal(resolveGoogleAuthStartUrl(value), '')
  }
})

test('allows explicit local development configuration', () => {
  const local = 'http://localhost:3000/api/customer-auth/google'
  assert.equal(resolveGoogleAuthStartUrl(local, true), local)
  assert.equal(resolveGoogleAuthStartUrl(local, false), '')
})

test('maps known authentication errors', () => {
  assert.equal(
    getGoogleAuthErrorMessage('invalid_state'),
    'Your sign-in session expired. Please try again.'
  )
  assert.equal(
    getGoogleAuthErrorMessage('cancelled'),
    'Google sign-in was cancelled.'
  )
})

test('handles unknown errors without displaying raw input', () => {
  for (const value of ['unknown', 'constructor', '__proto__']) {
    assert.equal(
      getGoogleAuthErrorMessage(value),
      'Google sign-in failed. Please try again.'
    )
  }
})

test('handles absent and malformed error parameters', () => {
  for (const value of [undefined, null, '', [], {}]) {
    assert.equal(getGoogleAuthErrorMessage(value), '')
  }
})
