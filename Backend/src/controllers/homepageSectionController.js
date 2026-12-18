'use strict';

const { sequelize, HomepageSection } = require('../models');

const ALLOWED_KEYS = [
    'hero_banner',
    'shopping_benefits',
    'shop_categories',
    'shop_brands',
    'discount_products',
    'top_rated_products',
    'promo_banner_1',
    'category_product_rows',
    'promo_banner_2',
    'just_for_you',
];

const ALLOWED_KEY_SET = new Set(ALLOWED_KEYS);

const order = [
    ['sort_order', 'ASC'],
    ['id', 'ASC'],
];

const serialize = section => {
    const value = section.get({ plain: true });

    return {
        section_key: value.section_key,
        title: value.title,
        is_active: Boolean(value.is_active),
        sort_order: value.sort_order,
        settings: value.settings || {},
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
                await require('../services/comboCheckoutGate')
                    .applicationComboEnabled(
                        require('../models').sequelize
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
        submitted.length !== ALLOWED_KEYS.length) {
        return res.status(400).json({
            message: 'All ten homepage sections are required',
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

        if (!ALLOWED_KEY_SET.has(section_key) ||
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
            sort_order >= ALLOWED_KEYS.length ||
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
                : ['after_category_row'];

        if (settings !== undefined) {
            const keys = Object.keys(settings);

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

    const categorySection = submitted.find(
        section => section.section_key === 'category_product_rows'
    );

    const categoryOrder = categorySection.sort_order;

    const isAdjacentToCategoryRows = section =>
        section.section_key !== 'category_product_rows' &&
        Math.abs(section.sort_order - categoryOrder) === 1;

    try {
        await sequelize.transaction(async transaction => {
            const existing = await HomepageSection.findAll({
                transaction,
                lock: transaction.LOCK.UPDATE,
            });

            const existingKeys = new Set(
                existing.map(section => section.section_key)
            );

            if (existing.length !== ALLOWED_KEYS.length ||
                ALLOWED_KEYS.some(key => !existingKeys.has(key))) {
                const error = new Error(
                    'Homepage section configuration is incomplete'
                );
                error.status = 409;
                throw error;
            }

            for (const section of submitted) {
                await HomepageSection.update(
                    {
                        title: section.title.trim(),
                        is_active: section.is_active,
                        sort_order: section.sort_order,
                        settings: isAdjacentToCategoryRows(section) &&
                            section.settings?.after_category_row !== undefined
                            ? {
                                after_category_row:
                                    section.settings.after_category_row,
                            }
                            : {},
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
