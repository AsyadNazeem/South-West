import test from 'node:test'
import assert from 'node:assert/strict'
import {PAYMENT_AVAILABILITY,isPaymentMethodEnabled} from '../src/config/paymentAvailability.js'
import backend from '../../../Backend/src/config/paymentAvailability.js'
test('Customer and backend agree on every payment method and alias',()=>{
  assert.deepEqual(PAYMENT_AVAILABILITY,backend.PAYMENT_AVAILABILITY)
  assert.ok(Object.isFrozen(PAYMENT_AVAILABILITY))
  for (const key of ['cash','cod','card','koko','mintpay','constructor',null,123])
    assert.equal(isPaymentMethodEnabled(key),backend.isPaymentMethodEnabled(key))
})
