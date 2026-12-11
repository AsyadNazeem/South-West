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

test('queue preserves validated discrepancy reasons', async () => {
    const gateway = createGatewayAdminApi({
        async get() {
            return {
                data: {
                    environment: 'sandbox',
                    readOnly: true,
                    payments: [{
                        id: '1',
                        reconciliationReasons: [
                            'AMOUNT_MISMATCH',
                            'LATE_PAYMENT_SUCCESS'
                        ]
                    }],
                    refunds: [{
                        id: '2',
                        reconciliationReasons: [
                            'UNVERIFIED_REFUND_OUTCOME'
                        ]
                    }]
                }
            }
        }
    })

    const result =
        await gateway.getReconciliationQueue()

    assert.deepEqual(
        result.payments[0].reconciliationReasons,
        [
            'AMOUNT_MISMATCH',
            'LATE_PAYMENT_SUCCESS'
        ]
    )

    assert.deepEqual(
        result.refunds[0].reconciliationReasons,
        ['UNVERIFIED_REFUND_OUTCOME']
    )
})

test('queue rejects malformed discrepancy reasons', async () => {
    for (const reasons of [
        undefined,
        null,
        'AMOUNT_MISMATCH',
        [123],
        ['<script>'],
        ['a'.repeat(100)]
    ]) {
        const gateway = createGatewayAdminApi({
            async get() {
                return {
                    data: {
                        environment: 'sandbox',
                        readOnly: true,
                        payments: [{
                            id: '1',
                            reconciliationReasons: reasons
                        }],
                        refunds: []
                    }
                }
            }
        })

        await assert.rejects(
            gateway.getReconciliationQueue(),
            /INVALID_GATEWAY_RESPONSE/
        )
    }
})

test('queue accepts evidence awaiting initial review', async () => {
    const gateway = createGatewayAdminApi({
        async get() {
            return {
                data: {
                    environment: 'sandbox',
                    readOnly: true,
                    payments: [{
                        id: '1',
                        reconciliationReasons: []
                    }],
                    refunds: []
                }
            }
        }
    })

    const result =
        await gateway.getReconciliationQueue()

    assert.equal(result.payments.length, 1)

    assert.deepEqual(
        result.payments[0].reconciliationReasons,
        []
    )
})

test('recovery posts only a validated evidence digest', async () => {
    const digest = 'e'.repeat(64)
    const gateway = createGatewayAdminApi({
        async post(path, body) {
            assert.equal(path, `/gateway-admin/payment-evidence/${digest}/recover`)
            assert.deepEqual(body, {})
            return { data: { status: 'needs_reconciliation', reason: 'LATE_PAYMENT_SUCCESS' } }
        }
    })
    assert.equal((await gateway.recoverPaymentEvidence(digest)).status, 'needs_reconciliation')
})

test('recovery rejects unsafe digest and unrecognized outcome', async () => {
    const gateway = createGatewayAdminApi({
        async post() { return { data: { status: 'paid' } } }
    })
    await assert.rejects(gateway.recoverPaymentEvidence('../event'))
    await assert.rejects(gateway.recoverPaymentEvidence('f'.repeat(64)))
})
