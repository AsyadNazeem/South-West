'use strict';

/**
 * Expand selected campaign categories to include all descendants.
 * Keep identifiers as strings to preserve BIGINT precision.
 */
function expandCampaignCategories(targets, categories) {
    const childrenByParent = new Map();

    for (const category of categories) {
        if (category.parent_id == null) continue;

        const parentId = String(category.parent_id);
        const categoryId = String(category.id);

        if (!childrenByParent.has(parentId)) {
            childrenByParent.set(parentId, []);
        }

        childrenByParent.get(parentId).push(categoryId);
    }

    const visited = new Set();

    const pending = targets
        .filter(target => target.category_id != null)
        .map(target => String(target.category_id));

    while (pending.length) {
        const categoryId = pending.pop();

        if (visited.has(categoryId)) continue;

        visited.add(categoryId);

        for (const childId of childrenByParent.get(categoryId) || []) {
            if (!visited.has(childId)) {
                pending.push(childId);
            }
        }
    }

    return [...visited].map(category_id => ({
        category_id
    }));
}

module.exports = { expandCampaignCategories };
