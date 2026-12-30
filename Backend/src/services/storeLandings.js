'use strict';

const { QueryTypes } = require('sequelize');
const { slugPattern } = require('../utils/landingIdentity');

// Both namespaces and their parents come from one consistent statement.
async function inventory(db) {
    const rows = await db.query(`SELECT e.*,u.slug,COUNT(*) OVER () AS inventory_count FROM (
        SELECT 'category' kind,id,name,description,image_url,parent_id,is_active FROM categories
        UNION ALL SELECT 'brand',id,name,description,image_url,NULL,is_active FROM brands
    ) e LEFT JOIN store_landing_urls u ON u.kind=e.kind AND u.entity_id=e.id
    ORDER BY e.kind,e.id`, { type: QueryTypes.SELECT });
    if (rows.length && Number(rows[0].inventory_count) !== rows.length) throw new Error('Incomplete landing inventory');
    return visibleEntities(rows);
}

function visibleEntities(rows) {
    const categories = new Map(rows.filter(r => r.kind === 'category').map(r => [String(r.id), r]));
    const result = [];
    for (const row of rows) {
        if (!row.slug || !slugPattern.test(row.slug)) throw new Error('Missing landing identity');
        const ancestors = [];
        const seen = new Set([String(row.id)]);
        let cursor = row;
        let visible = !!Number(row.is_active);
        while (cursor.parent_id != null) {
            cursor = categories.get(String(cursor.parent_id));
            if (!cursor || seen.has(String(cursor.id))) throw new Error('Invalid category hierarchy');
            seen.add(String(cursor.id));
            visible = visible && !!Number(cursor.is_active);
            ancestors.unshift(String(cursor.id));
        }
        if (visible) result.push({kind:row.kind, id:String(row.id), name:row.name, description:row.description,
            image_url:row.image_url, slug:row.slug, ancestors});
    }
    return result;
}

module.exports = { inventory, visibleEntities };
