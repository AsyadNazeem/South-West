'use strict';

const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
    class ReviewInvitation extends Model {
        static associate(models) {
            ReviewInvitation.belongsTo(models.Order, {
                foreignKey: 'order_id',
                as: 'order'
            });

            ReviewInvitation.hasMany(
                models.ReviewInvitationItem, {
                    foreignKey: 'invitation_id',
                    as: 'items'
                }
            );
        }
    }

    ReviewInvitation.init({
        id: {
            type: DataTypes.BIGINT.UNSIGNED,
            primaryKey: true,
            autoIncrement: true
        },
        order_id: {
            type: DataTypes.BIGINT.UNSIGNED,
            allowNull: false,
            unique: true
        },
        status: {
            type: DataTypes.ENUM(
                'pending',
                'processing',
                'reminder_pending',
                'completed',
                'skipped',
                'failed'
            ),
            allowNull: false,
            defaultValue: 'pending'
        },
        scheduled_at: {
            type: DataTypes.DATE,
            allowNull: false
        },
        sent_at: DataTypes.DATE,
        reminder_at: DataTypes.DATE,
        reminder_sent_at: DataTypes.DATE,
        next_attempt_at: DataTypes.DATE,
        processing_started_at: DataTypes.DATE,
        processing_token: DataTypes.STRING(64),
        opted_out_at: DataTypes.DATE,
        attempt_count: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            defaultValue: 0
        },
        last_error: DataTypes.TEXT
    }, {
        sequelize,
        modelName: 'ReviewInvitation',
        tableName: 'review_invitations',
        timestamps: true,
        underscored: true
    });

    return ReviewInvitation;
};
