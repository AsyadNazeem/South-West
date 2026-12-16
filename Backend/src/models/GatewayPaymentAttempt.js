'use strict';

module.exports = (sequelize, D) => {
    const GatewayPaymentAttempt = sequelize.define('GatewayPaymentAttempt', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        provider: { type: D.STRING(32), allowNull: false },
        environment: { type: D.ENUM('sandbox', 'live'), allowNull: false },
        provenance: { type: D.ENUM('synthetic_test', 'payable_sdk_sandbox', 'legacy_unknown', 'live_provider', 'payable_direct_sandbox'), allowNull: false, defaultValue: 'legacy_unknown' },
        payment_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        order_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        merchant_invoice_ref: { type: D.STRING(100), allowNull: false },
        provider_session_uid: { type: D.STRING(150), allowNull: true },
        provider_status_indicator: { type: D.TEXT, allowNull: true },
        provider_order_id: { type: D.STRING(150), allowNull: true },
        provider_transaction_id: { type: D.STRING(150), allowNull: true },
        expected_amount: { type: D.DECIMAL(15, 2), allowNull: false },
        currency: { type: D.STRING(3), allowNull: false },
        status: { type: D.ENUM('created', 'session_requested', 'awaiting_payment', 'confirmed', 'failed', 'cancelled', 'expired', 'unknown'), allowNull: false },
        session_expires_at: { type: D.DATE(3), allowNull: true },
        last_reconciled_at: { type: D.DATE(3), allowNull: true },
        error_code: { type: D.STRING(32), allowNull: true }
    }, {
        defaultScope: {
            attributes: {
                exclude: [
                    'provider_session_uid',
                    'provider_status_indicator'
                ]
            }
        },
        tableName: 'gateway_payment_attempts', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
    GatewayPaymentAttempt.associate = models => {
        GatewayPaymentAttempt.belongsTo(models.Payment, { foreignKey: 'payment_id' });
        GatewayPaymentAttempt.belongsTo(models.Order, { foreignKey: 'order_id' });
        GatewayPaymentAttempt.hasMany(models.GatewayRefund, { foreignKey: 'attempt_id' });
        GatewayPaymentAttempt.hasMany(models.GatewayWebhookEvent, { foreignKey: 'attempt_id' });
    };
    return GatewayPaymentAttempt;
};
