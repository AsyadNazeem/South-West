'use strict';

const { sequelize, HomepageSection, Category } = require('../models');

const order = [
    ['sort_order', 'ASC'],
    ['id', 'ASC'],
];

const normalizeSettings = settings => {
    let value = settings;

    if (typeof value === 'string') {
        try {
            value = JSON.parse(value);
        } catch {
            return {};
        }
    }

    return value &&
        typeof value === 'object' &&
        !Array.isArray(value)
        ? value
        : {};
};

const serialize = section => {
    const value = section.get({ plain: true });

    return {
        section_key: value.section_key,
        title: value.title,
        is_active: Boolean(value.is_active),
        sort_order: value.sort_order,
        settings: normalizeSettings(value.settings),
    };
};

const getPublicSections = async (req, res) => {
    try {
        const sections = await HomepageSection.findAll({
            order,
        });

        return res.status(200).json({
            data: sections.map(serialize),
            combo_offers_enabled:
                res.locals.comboOffersEnabled === true ||
                (
                    process.env.NODE_ENV === 'development' &&
                    process.env.COMBO_LOCAL_TEST === '1' &&
                    await require('../services/comboInventory')
                        .enabled(require('../models').sequelize)
                ),
        });
    } catch (error) {
        console.error('Failed to load public homepage sections:', error);

        return res.status(500).json({
            message: 'Unable to load homepage sections',
        });
    }
};

const getAdminSections = async (req, res) => {
    try {
        const sections = await HomepageSection.findAll({ order });

        return res.status(200).json({
            data: sections.map(serialize),
        });
    } catch (error) {
        console.error('Failed to load admin homepage sections:', error);

        return res.status(500).json({
            message: 'Unable to load homepage sections',
        });
    }
};

const updateSections = async (req, res) => {
    const submitted = req.body?.sections;

    if (!Array.isArray(submitted) ||
        submitted.length === 0 ||
        submitted.length > 200) {
        return res.status(400).json({
            message: 'A valid homepage section configuration is required',
        });
    }

    const seenKeys = new Set();
    const seenOrders = new Set();

    for (const section of submitted) {
        if (!section ||
            typeof section !== 'object' ||
            Array.isArray(section)) {
            return res.status(400).json({
                message: 'Invalid homepage section',
            });
        }

        const {
            section_key,
            title,
            is_active,
            sort_order,
            settings,
        } = section;

        if (typeof section_key !== 'string' ||
            !/^[a-z][a-z0-9_]{0,99}$/.test(section_key) ||
            seenKeys.has(section_key)) {
            return res.status(400).json({
                message: 'Invalid or duplicate section key',
            });
        }

        seenKeys.add(section_key);

        if (typeof title !== 'string' ||
            !title.trim() ||
            title.length > 200) {
            return res.status(400).json({
                message: `Invalid title for ${section_key}`,
            });
        }

        if (typeof is_active !== 'boolean') {
            return res.status(400).json({
                message: `Invalid visibility for ${section_key}`,
            });
        }

        if (!Number.isInteger(sort_order) ||
            sort_order < 0 ||
            sort_order >= submitted.length ||
            seenOrders.has(sort_order)) {
            return res.status(400).json({
                message: `Invalid display order for ${section_key}`,
            });
        }

        seenOrders.add(sort_order);

        if (settings !== undefined &&
            (settings === null ||
             typeof settings !== 'object' ||
             Array.isArray(settings))) {
            return res.status(400).json({
                message: `Invalid settings for ${section_key}`,
            });
        }

        const allowedSettings =
            section_key === 'category_product_rows'
                ? []
                : ['after_category_row', 'after_category_id'];

        if (settings !== undefined) {
            const keys = Object.keys(settings);

            if (settings.after_category_id !== undefined &&
                (typeof settings.after_category_id !== 'string' ||
                 !/^[1-9][0-9]{0,19}$/.test(settings.after_category_id) ||
                 settings.after_category_row !== undefined)) {
                return res.status(400).json({
                    message: 'Invalid category placement',
                });
            }

            if (keys.some(key => !allowedSettings.includes(key))) {
                return res.status(400).json({
                    message: `Unsupported settings for ${section_key}`,
                });
            }

            if (section_key !== 'category_product_rows' &&
                settings.after_category_row !== undefined &&
                (!Number.isSafeInteger(settings.after_category_row) ||
                 settings.after_category_row < 1)) {
                return res.status(400).json({
                    message: 'Category row position must be a positive integer',
                });
            }
        }
    }

    try {
        await sequelize.transaction(async transaction => {
            const existing = await HomepageSection.findAll({
                transaction,
                lock: transaction.LOCK.UPDATE,
            });

            const existingKeys = new Set(
                existing.map(section => section.section_key)
            );

            if (existing.length !== submitted.length ||
                submitted.some(section =>
                    !existingKeys.has(section.section_key)
                )) {
                const error = new Error(
                    'Homepage section configuration is incomplete'
                );
                error.status = 409;
                throw error;
            }

            const previousSettings = new Map(
                existing.map(section => [
                    section.section_key,
                    normalizeSettings(section.settings),
                ])
            );

            for (const section of submitted) {
                const categoryId = section.settings?.after_category_id;

                if (categoryId !== undefined &&
                    String(previousSettings.get(section.section_key)?.after_category_id) !== categoryId) {
                    const category = await Category.findByPk(categoryId, {
                        attributes: ['id'],
                        transaction,
                    });

                    if (!category) {
                        const error = new Error(
                            'Selected homepage category no longer exists'
                        );
                        error.status = 409;
                        throw error;
                    }
                }
            }

            for (const section of submitted) {
                await HomepageSection.update(
                    {
                        title: section.title.trim(),
                        is_active: section.is_active,
                        sort_order: section.sort_order,
                        settings: section.settings || {},
                    },
                    {
                        where: { section_key: section.section_key },
                        transaction,
                    }
                );
            }
        });

        const sections = await HomepageSection.findAll({ order });

        return res.status(200).json({
            message: 'Homepage sections updated successfully',
            data: sections.map(serialize),
        });
    } catch (error) {
        console.error('Failed to update homepage sections:', error);

        return res.status(error.status === 409 ? 409 : 500).json({
            message: error.status === 409
                ? error.message
                : 'Unable to update homepage sections',
        });
    }
};

module.exports = {
    getPublicSections,
    getAdminSections,
    updateSections,
};
