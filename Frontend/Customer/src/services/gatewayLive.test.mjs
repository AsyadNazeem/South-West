import test from 'node:test'
import assert from 'node:assert/strict'
import {
  productionGatewayEnabled,
  validateHostedPaymentUrl
} from './gatewayPayment.js'

test('production gateway requires explicit production configuration', () => {
  const env = {
    MODE: 'production',
    PROD: true,
    VITE_PAYABLE_LIVE: 'true',
    VITE_API_URL: 'https://api.southwest.lk/api'
  }
  const origin = 'https://southwest.lk'
  assert.equal(productionGatewayEnabled(env, origin), true)

  for (const override of [
    { MODE: 'staging' },
    { PROD: false },
    { VITE_PAYABLE_LIVE: 'false' },
    { VITE_API_URL: 'https://api-staging.southwest.lk/api' }
  ]) {
    assert.equal(productionGatewayEnabled(
      { ...env, ...override }, origin), false)
  }

  assert.equal(productionGatewayEnabled(
    env, 'https://staging.southwest.lk'), false)
})

test('live payment URLs enforce environment isolation', () => {
  const live = 'https://ipgpayment.payable.lk/ipg/pro/?uid=test'
  const sandbox = 'https://sandboxipgpayment.payable.lk/ipg/sandbox/?uid=test'

  assert.equal(validateHostedPaymentUrl(live, 'live'), live)
  assert.equal(validateHostedPaymentUrl(sandbox), sandbox)

  assert.throws(() => validateHostedPaymentUrl(live))
  assert.throws(() => validateHostedPaymentUrl(sandbox, 'live'))

  for (const url of [
    live.replace('https:', 'http:'),
    live.replace('.lk', '.lk.evil.example'),
    live.replace('/pro/', '/sandbox/'),
    live + '&extra=1',
    live + '#fragment'
  ]) {
    assert.throws(() => validateHostedPaymentUrl(url, 'live'))
  }
})
