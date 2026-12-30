'use strict';

const { QueryTypes } = require('sequelize');

const namespaces = { category: 'categories', brand: 'brands' };
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function slugBase(name, kind) {
    return String(name).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').slice(0, 85).replace(/^-+|-+$/g, '') || kind;
}

// Reserved rows survive business deletion. This runs inside the entity creation transaction.
async function reserveSlug(db, transaction, kind, entity) {
    if (!Object.hasOwn(namespaces, kind)) throw new Error('Invalid landing namespace');
    const base = slugBase(entity.name, kind);
    for (let attempt = 0; attempt < 1000; attempt++) {
        const slug = attempt === 0 ? base : base + '-' + entity.id + (attempt === 1 ? '' : '-' + attempt);
        try {
            await db.query('INSERT INTO store_landing_urls (kind,entity_id,slug) VALUES (?,?,?)',
                { replacements: [kind, entity.id, slug], transaction });
            return slug;
        } catch (error) {
            if (error.original?.code !== 'ER_DUP_ENTRY') throw error;
            const existing = await db.query('SELECT slug FROM store_landing_urls WHERE kind=? AND entity_id=? FOR UPDATE',
                { replacements: [kind, entity.id], type: QueryTypes.SELECT, transaction });
            if (existing.length) throw new Error('Landing identity already reserved for this ID');
        }
    }
    throw new Error('Unable to reserve a unique landing slug');
}

module.exports = { namespaces, slugPattern, slugBase, reserveSlug };
