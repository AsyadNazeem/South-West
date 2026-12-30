'use strict';

const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
    class ReviewInvitationItem extends Model {
        static associate(models) {
            ReviewInvitationItem.belongsTo(
                models.ReviewInvitation, {
                    foreignKey: 'invitation_id',
                    as: 'invitation'
                }
            );

            ReviewInvitationItem.belongsTo(models.Item, {
                foreignKey: 'item_id',
                as: 'item'
            });

            ReviewInvitationItem.belongsTo(
                models.ProductReview, {
                    foreignKey: 'review_id',
                    as: 'review'
                }
            );
        }
    }

    ReviewInvitationItem.init({
        id: {
            type: DataTypes.BIGINT.UNSIGNED,
            primaryKey: true,
            autoIncrement: true
        },
        invitation_id: {
            type: DataTypes.BIGINT.UNSIGNED,
            allowNull: false
        },
        item_id: {
            type: DataTypes.BIGINT.UNSIGNED,
            allowNull: false
        },
        token_hash: {
            type: DataTypes.STRING(64),
            unique: true
        },
        expires_at: DataTypes.DATE,
        reviewed_at: DataTypes.DATE,
        review_id: DataTypes.BIGINT.UNSIGNED
    }, {
        sequelize,
        modelName: 'ReviewInvitationItem',
        tableName: 'review_invitation_items',
        timestamps: true,
        underscored: true
    });

    return ReviewInvitationItem;
};
