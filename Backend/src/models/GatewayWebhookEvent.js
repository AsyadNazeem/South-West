'use strict';

module.exports = (sequelize, D) => {
    const GatewayWebhookEvent = sequelize.define('GatewayWebhookEvent', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        provider: { type: D.STRING(32), allowNull: false },
        environment: { type: D.ENUM('sandbox', 'live'), allowNull: false },
        attempt_id: { type: D.BIGINT.UNSIGNED, allowNull: true },
        refund_id: { type: D.BIGINT.UNSIGNED, allowNull: true },
        event_kind: { type: D.ENUM('payment', 'refund'), allowNull: false },
        event_digest: { type: D.STRING(64), allowNull: false },
        status: { type: D.ENUM('needs_reconciliation', 'reviewed'), allowNull: false }
    }, { tableName: 'gateway_webhook_events', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });
    GatewayWebhookEvent.associate = models => {
        GatewayWebhookEvent.belongsTo(models.GatewayPaymentAttempt, { foreignKey: 'attempt_id' });
        GatewayWebhookEvent.belongsTo(models.GatewayRefund, { foreignKey: 'refund_id' });
    };
    return GatewayWebhookEvent;
};
