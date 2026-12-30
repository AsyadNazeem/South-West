export function createGatewayAdminApi(api) {
    function identifier(value) {
        if (
            typeof value === 'number' &&
            !Number.isSafeInteger(value)
        ) {
            throw new Error('INVALID_IDENTIFIER')
        }

        const id = String(value ?? '')

        if (!/^[1-9][0-9]{0,19}$/.test(id)) {
            throw new Error('INVALID_IDENTIFIER')
        }

        return id
    }

    async function getPaymentOverview(paymentId) {
        const id = identifier(paymentId)

        const { data } = await api.get(
            `/gateway-admin/payments/${id}`
        )

        if (
            !data ||
            String(data.paymentId) !== id ||
            data.refundDispatchEnabled !== false ||
            data.refundReservationEnabled !== false
        ) {
            throw new Error('INVALID_GATEWAY_RESPONSE')
        }

        return data
    }

    function validateEvidence(items) {
        return items.map(item => {
            if (
                !item ||
                !Array.isArray(item.reconciliationReasons) ||
                !item.reconciliationReasons.every(reason =>
                    typeof reason === 'string' &&
                    /^[A-Z][A-Z0-9_]{0,63}$/.test(reason)
                )
            ) {
                throw new Error('INVALID_GATEWAY_RESPONSE')
            }

            return item
        })
    }

    async function getReconciliationQueue(
        environment = 'sandbox',
        limit = 50
    ) {
        if (
            !['sandbox', 'live'].includes(environment) ||
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 100
        ) {
            throw new Error('INVALID_FILTER')
        }

        const { data } = await api.get(
            '/gateway-admin/reconciliation',
            { params: { environment, limit } }
        )

        if (
            data?.readOnly !== true ||
            data.environment !== environment ||
            !Array.isArray(data.payments) ||
            !Array.isArray(data.refunds)
        ) {
            throw new Error('INVALID_GATEWAY_RESPONSE')
        }

        return {
            ...data,
            payments: validateEvidence(data.payments),
            refunds: validateEvidence(data.refunds)
        }
    }

    async function recoverPaymentEvidence(digest) {
        if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
            throw new Error('INVALID_EVIDENCE');
        }
        const { data } = await api.post(
            `/gateway-admin/payment-evidence/${digest}/recover`,
            {}
        );
        if (!data || !['settled', 'needs_reconciliation', 'failed'].includes(data.status)) {
            throw new Error('INVALID_GATEWAY_RESPONSE');
        }
        return data;
    }

    return Object.freeze({
        getPaymentOverview,
        getReconciliationQueue,
        recoverPaymentEvidence
    })
}
