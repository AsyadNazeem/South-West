'use strict';

module.exports = {
    async up(queryInterface) {
        const columns = await queryInterface.describeTable('gateway_payment_attempts');
        if (columns.provenance) return;
        await queryInterface.addColumn('gateway_payment_attempts', 'provenance', {
            type: require('sequelize').DataTypes.ENUM('synthetic_test', 'payable_sdk_sandbox', 'legacy_unknown', 'live_provider'),
            allowNull: false,
            defaultValue: 'legacy_unknown'
        });
    },
    async down(queryInterface) {
        const columns = await queryInterface.describeTable('gateway_payment_attempts');
        if (!columns.provenance) return;
        const [rows] = await queryInterface.sequelize.query(
            "SELECT COUNT(*) AS count FROM gateway_payment_attempts WHERE provenance <> 'legacy_unknown'"
        );
        if (Number(rows[0].count) > 0) throw new Error('Preserve payment attempt provenance before rollback');
        await queryInterface.removeColumn('gateway_payment_attempts', 'provenance');
    }
};
