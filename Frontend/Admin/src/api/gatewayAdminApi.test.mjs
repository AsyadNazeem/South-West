import test from 'node:test'
import assert from 'node:assert/strict'
import { createGatewayAdminApi } from './gatewayAdminApi.js'

test('overview uses read-only endpoint', async () => {
    const api = createGatewayAdminApi({
        async get(path) {
            assert.equal(
                path,
                '/gateway-admin/payments/20'
            )

            return {
                data: {
                    paymentId: '20',
                    refundDispatchEnabled: false,
                    refundReservationEnabled: false
                }
            }
        }
    })

    assert.equal(
        (await api.getPaymentOverview('20')).paymentId,
        '20'
    )
})

test('unsafe identifiers cannot invoke API', async () => {
    const api = createGatewayAdminApi({
        get() {
            assert.fail('Unexpected API call')
        }
    })

    for (const id of [
        '../20', '0', null, '20/30',
        Number.MAX_SAFE_INTEGER + 1
    ]) {
        await assert.rejects(
            api.getPaymentOverview(id)
        )
    }
})

test('mismatched payment response is rejected', async () => {
    const api = createGatewayAdminApi({
        async get() {
            return {
                data: {
                    paymentId: '21',
                    refundDispatchEnabled: false,
                    refundReservationEnabled: false
                }
            }
        }
    })

    await assert.rejects(
        api.getPaymentOverview('20')
    )
})

test('financial write capabilities are rejected', async () => {
    const api = createGatewayAdminApi({
        async get() {
            return {
                data: {
                    paymentId: '20',
                    refundDispatchEnabled: true,
                    refundReservationEnabled: false
                }
            }
        }
    })

    await assert.rejects(
        api.getPaymentOverview('20')
    )
})

test('queue requests are environment scoped', async () => {
    const api = createGatewayAdminApi({
        async get(path, options) {
            assert.equal(
                path,
                '/gateway-admin/reconciliation'
            )

            assert.deepEqual(options.params, {
                environment: 'live',
                limit: 25
            })

            return {
                data: {
                    environment: 'live',
                    payments: [],
                    refunds: [],
                    readOnly: true
                }
            }
        }
    })

    assert.equal(
        (await api.getReconciliationQueue(
            'live', 25
        )).readOnly,
        true
    )
})

test('invalid filters cannot invoke API', async () => {
    const api = createGatewayAdminApi({
        get() {
            assert.fail('Unexpected API call')
        }
    })

    await assert.rejects(
        api.getReconciliationQueue('invalid')
    )

    await assert.rejects(
        api.getReconciliationQueue('sandbox', 101)
    )
})

test('queue rejects inconsistent environment', async () => {
    const api = createGatewayAdminApi({
        async get() {
            return {
                data: {
                    environment: 'live',
                    payments: [],
                    refunds: [],
                    readOnly: true
                }
            }
        }
    })

    await assert.rejects(
        api.getReconciliationQueue('sandbox')
    )
})

test('unavailable endpoint is not an empty queue', async () => {
    const api = createGatewayAdminApi({
        async get() {
            throw new Error('Unavailable')
        }
    })

    await assert.rejects(
        api.getReconciliationQueue()
    )
})
