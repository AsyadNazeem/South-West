'use strict';

module.exports = (sequelize, D) => {
    const Model = sequelize.define('ComboOfferImage', {
        id: { type: D.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
        combo_offer_id: { type: D.BIGINT.UNSIGNED, allowNull: false },
        storage_key: { type: D.STRING(255), allowNull: false },
        alt_text: { type: D.STRING(255), allowNull: true },
        position: { type: D.SMALLINT.UNSIGNED, allowNull: false },
        created_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
        updated_by: { type: D.BIGINT.UNSIGNED, allowNull: true },
    }, { tableName: 'combo_offer_images', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

    Model.associate = models => {
        Model.belongsTo(models.ComboOffer, { foreignKey: 'combo_offer_id', as: 'offer', constraints: false });
    };
    return Model;
};
