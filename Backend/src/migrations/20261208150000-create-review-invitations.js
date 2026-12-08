'use strict';

module.exports = {
    async up(queryInterface, Sequelize) {
        await queryInterface.createTable('review_invitations', {
            id: {
                type: Sequelize.BIGINT.UNSIGNED,
                primaryKey: true,
                autoIncrement: true,
                allowNull: false
            },
            order_id: {
                type: Sequelize.BIGINT.UNSIGNED,
                allowNull: false,
                unique: true,
                references: { model: 'orders', key: 'id' },
                onDelete: 'CASCADE'
            },
            status: {
                type: Sequelize.ENUM(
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
                type: Sequelize.DATE,
                allowNull: false
            },
            sent_at: Sequelize.DATE,
            reminder_at: Sequelize.DATE,
            reminder_sent_at: Sequelize.DATE,
            next_attempt_at: Sequelize.DATE,
            processing_started_at: Sequelize.DATE,
            processing_token: Sequelize.STRING(64),
            opted_out_at: Sequelize.DATE,
            attempt_count: {
                type: Sequelize.INTEGER.UNSIGNED,
                allowNull: false,
                defaultValue: 0
            },
            last_error: Sequelize.TEXT,
            created_at: {
                type: Sequelize.DATE,
                allowNull: false
            },
            updated_at: {
                type: Sequelize.DATE,
                allowNull: false
            }
        });

        try {
            await queryInterface.createTable(
                'review_invitation_items', {
                id: {
                    type: Sequelize.BIGINT.UNSIGNED,
                    primaryKey: true,
                    autoIncrement: true,
                    allowNull: false
                },
                invitation_id: {
                    type: Sequelize.BIGINT.UNSIGNED,
                    allowNull: false,
                    references: {
                        model: 'review_invitations',
                        key: 'id'
                    },
                    onDelete: 'CASCADE'
                },
                item_id: {
                    type: Sequelize.BIGINT.UNSIGNED,
                    allowNull: false,
                    references: {
                        model: 'items',
                        key: 'id'
                    },
                    onDelete: 'CASCADE'
                },
                token_hash: {
                    type: Sequelize.STRING(64),
                    allowNull: true,
                    unique: true
                },
                expires_at: Sequelize.DATE,
                reviewed_at: Sequelize.DATE,
                review_id: {
                    type: Sequelize.BIGINT.UNSIGNED,
                    allowNull: true,
                    references: {
                        model: 'product_reviews',
                        key: 'id'
                    },
                    onDelete: 'SET NULL'
                },
                created_at: {
                    type: Sequelize.DATE,
                    allowNull: false
                },
                updated_at: {
                    type: Sequelize.DATE,
                    allowNull: false
                }
            });
        } catch (error) {
            await queryInterface.dropTable('review_invitations');
            throw error;
        }

        try {
            await queryInterface.addIndex(
                'review_invitation_items',
                ['invitation_id', 'item_id'],
                {
                    unique: true,
                    name: 'review_invitation_item_unique'
                }
            );

            await queryInterface.addIndex(
                'review_invitations',
                ['status', 'scheduled_at'],
                { name: 'review_invitation_schedule_idx' }
            );

            await queryInterface.addIndex(
                'review_invitations',
                ['status', 'reminder_at'],
                { name: 'review_invitation_reminder_idx' }
            );

            await queryInterface.addIndex(
                'review_invitations',
                ['status', 'next_attempt_at'],
                { name: 'review_invitation_retry_idx' }
            );
        } catch (error) {
            await queryInterface.dropTable(
                'review_invitation_items'
            );
            await queryInterface.dropTable(
                'review_invitations'
            );
            throw error;
        }
    },

    async down(queryInterface) {
        await queryInterface.dropTable(
            'review_invitation_items'
        );
        await queryInterface.dropTable(
            'review_invitations'
        );
    }
};
