'use strict';

const { QueryTypes } = require('sequelize');

async function getVerifiedCollections({
    sequelize, range, scope, transaction
}) {
    const allowedScopes = {
        synthetic: ['sandbox', 'synthetic_test'],
        sandbox: ['sandbox', 'payable_sdk_sandbox', 'payable_direct_sandbox'],
        live: ['live', 'live_provider']
    };

    if (!Object.prototype.hasOwnProperty.call(
        allowedScopes, scope
    )) {
        throw new Error('INVALID_FINANCIAL_REPORT_SCOPE');
    }

    const [environment, ...provenances] = allowedScopes[scope];
    const provenance = provenances.join(',');
    const rows = await sequelize.query(`
        WITH refund_totals AS (
            SELECT
                attempt_id,
                SUM(CASE WHEN status='completed'
                    THEN amount ELSE 0 END) AS completed,
                SUM(CASE WHEN status IN ('pending','unknown')
                    THEN amount ELSE 0 END) AS reserved
            FROM gateway_refunds
            GROUP BY attempt_id
        ),
        candidates AS (
            SELECT
                p.id,
                p.payment_method AS paymentMethod,
                p.amount,
                COALESCE(rt.completed,0) AS completed,
                COALESCE(rt.reserved,0) AS reserved,
                CASE
                    WHEN a.id IS NOT NULL
                    AND a.status='confirmed'
                    AND a.currency='LKR'
                    ${scope === 'live' ? `AND EXISTS (
                        SELECT 1 FROM gateway_payment_evidence e
                        WHERE e.provider=a.provider AND e.environment=a.environment
                        AND BINARY e.merchant_invoice_ref=BINARY a.merchant_invoice_ref
                        AND BINARY e.provider_order_id=BINARY a.provider_order_id
                        AND BINARY e.provider_transaction_id=BINARY a.provider_transaction_id
                        AND e.status='settled' AND e.signed_status_code='1'
                        AND e.currency=a.currency
                        AND e.signed_amount REGEXP '^0*[0-9]{1,13}([.][0-9]{1,2})?$'
                        AND CAST(e.signed_amount AS DECIMAL(15,2))=a.expected_amount
                    )` : ''}
                    AND a.expected_amount=p.amount
                    AND p.amount=o.total_amount
                    AND p.amount>0
                    AND a.provider_order_id IS NOT NULL
                    AND TRIM(a.provider_order_id)<>''
                    AND a.provider_transaction_id IS NOT NULL
                    AND TRIM(a.provider_transaction_id)<>''
                    AND BINARY a.provider_transaction_id
                        = BINARY p.transaction_reference
                    AND p.payment_status=o.payment_status
                    AND p.payment_status=CASE
                        WHEN COALESCE(rt.completed,0)=0
                            THEN 'paid'
                        WHEN rt.completed=p.amount
                            THEN 'refunded'
                        ELSE 'partially_refunded'
                    END
                    AND COALESCE(rt.completed,0)
                        + COALESCE(rt.reserved,0)<=p.amount
                    AND (SELECT COUNT(*)
                        FROM payments p2
                        WHERE p2.order_id=o.id)=1
                    AND (SELECT COUNT(*)
                        FROM gateway_payment_attempts a2
                        WHERE a2.payment_id=p.id
                           OR a2.order_id=o.id)=1
                    AND (SELECT COUNT(*)
                        FROM invoices i2
                        WHERE i2.order_id=o.id)=1
                    AND i.id IS NOT NULL
                    AND BINARY i.invoice_number
                        = BINARY o.invoice_number
                    AND (i.customer_id <=> o.customer_id)
                    AND i.total_amount=p.amount
                    AND i.paid_amount=p.amount
                    AND i.balance_amount=0
                    AND i.status=CASE
                        WHEN p.payment_status='refunded'
                            THEN 'refunded'
                        ELSE 'paid'
                    END
                    AND NOT EXISTS (
                        SELECT 1
                        FROM gateway_refunds r
                        LEFT JOIN gateway_invoice_refund_adjustments j
                            ON j.refund_id=r.id
                        WHERE r.attempt_id=a.id
                        AND (
                            r.provider<>a.provider
                            OR r.environment<>a.environment
                            OR r.amount<=0
                            OR (
                                r.status='completed'
                                AND (
                                    r.provider_refund_transaction_id IS NULL
                                    OR TRIM(r.provider_refund_transaction_id)=''
                                    OR j.refund_id IS NULL
                                    OR j.invoice_id<>i.id
                                    OR j.amount<>r.amount
                                )
                            )
                            OR (
                                r.status<>'completed'
                                AND j.refund_id IS NOT NULL
                            )
                        )
                    )
                    AND NOT EXISTS (
                        SELECT 1
                        FROM gateway_invoice_refund_adjustments j
                        JOIN gateway_refunds r ON r.id=j.refund_id
                        WHERE j.invoice_id=i.id
                        AND r.attempt_id<>a.id
                    )
                    THEN 1 ELSE 0
                END AS consistent
            FROM payments p
            JOIN orders o ON o.id=p.order_id
            LEFT JOIN gateway_payment_attempts a
                ON a.id=(
                    SELECT MIN(a3.id)
                    FROM gateway_payment_attempts a3
                    WHERE a3.payment_id=p.id
                    AND a3.order_id=o.id
                    AND a3.provider='payable'
                    AND a3.environment = ?
                    AND a3.provenance IN (?)
                )
            LEFT JOIN refund_totals rt ON rt.attempt_id=a.id
            LEFT JOIN invoices i ON i.id=(
                SELECT MIN(i3.id)
                FROM invoices i3
                WHERE i3.order_id=o.id
            )
            WHERE o.order_type='online'
            AND p.payment_method='card'
            AND p.payment_status IN (
                'paid','partially_refunded','refunded'
            )
            AND a.id IS NOT NULL
            AND p.payment_date >= ?
            AND p.payment_date < ?
        )
        SELECT
            COUNT(CASE WHEN consistent=1 THEN 1 END)
                AS verifiedPaymentCount,
            COUNT(CASE WHEN consistent=0 THEN 1 END)
                AS reconciliationCount,
            COALESCE(SUM(CASE WHEN consistent=1
                THEN amount ELSE 0 END),0)
                AS grossCollectedAmount,
            COALESCE(SUM(CASE WHEN consistent=1
                THEN completed ELSE 0 END),0)
                AS completedRefundAmount,
            COALESCE(SUM(CASE WHEN consistent=1
                THEN reserved ELSE 0 END),0)
                AS reservedRefundAmount,
            COALESCE(SUM(CASE WHEN consistent=1
                THEN amount-completed ELSE 0 END),0)
                AS netCollectedAmount
        FROM candidates
    `, {
        replacements: [
            environment,
            provenances,
            range.start,
            range.endExclusive
        ],
        type: QueryTypes.SELECT,
        ...(transaction ? { transaction } : {})
    });

    const row = rows[0];

    return {
        verifiedPaymentCount: Number(row.verifiedPaymentCount),
        reconciliationCount: Number(row.reconciliationCount),
        grossCollectedAmount: String(row.grossCollectedAmount),
        completedRefundAmount: String(row.completedRefundAmount),
        reservedRefundAmount: String(row.reservedRefundAmount),
        netCollectedAmount: String(row.netCollectedAmount),
        currency: 'LKR',
        scope: 'online_card',
        environment,
        provenance,
        reportingScope: scope,
        dateBasis: 'original_payment_date',
        refundBasis: 'current_recorded_balance'
    };
}

module.exports = { getVerifiedCollections };
