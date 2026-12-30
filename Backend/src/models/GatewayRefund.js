'use strict';

module.exports = (sequelize, D) => {
    const GatewayRefund = sequelize.define('GatewayRefund', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        provider: { type: D.STRING(32), allowNull: false },
        environment: { type: D.ENUM('sandbox', 'live'), allowNull: false },
        attempt_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        refund_ref: { type: D.STRING(100), allowNull: false },
        amount: { type: D.DECIMAL(15, 2), allowNull: false },
        status: { type: D.ENUM('pending', 'unknown', 'completed', 'failed', 'cancelled'), allowNull: false },
        provider_refund_transaction_id: { type: D.STRING(150), allowNull: true }
    }, { tableName: 'gateway_refunds', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
    GatewayRefund.associate = models => {
        GatewayRefund.belongsTo(models.GatewayPaymentAttempt, { foreignKey: 'attempt_id' });
        GatewayRefund.hasMany(models.GatewayWebhookEvent, { foreignKey: 'refund_id' });
    };
    return GatewayRefund;
};
