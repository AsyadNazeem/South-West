'use strict';

const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
    class ReviewEmailOptOut extends Model {}

    ReviewEmailOptOut.init({
        id: {
            type: DataTypes.BIGINT.UNSIGNED,
            primaryKey: true,
            autoIncrement: true
        },
        email_hash: {
            type: DataTypes.CHAR(64),
            allowNull: false,
            unique: true
        },
        opted_out_at: {
            type: DataTypes.DATE,
            allowNull: false
        }
    }, {
        sequelize,
        modelName: 'ReviewEmailOptOut',
        tableName: 'review_email_opt_outs',
        timestamps: true,
        underscored: true
    });

    return ReviewEmailOptOut;
};
