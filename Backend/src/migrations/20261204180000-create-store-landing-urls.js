'use strict';

const { QueryTypes } = require('sequelize');
const { namespaces, reserveSlug, slugPattern } = require('../utils/landingIdentity');

module.exports = {
    async up(qi) {
        const db = qi.sequelize;
        for (const table of Object.values(namespaces)) {
            const schema = await qi.describeTable(table);
            if (!schema.id?.primaryKey || !/BIGINT.*UNSIGNED/i.test(schema.id.type) || !schema.name || !schema.is_active ||
                !schema.description || !schema.image_url || (table === 'categories' && !schema.parent_id)) throw new Error('Unexpected schema for ' + table);
        }
        await db.query(`CREATE TABLE IF NOT EXISTS store_landing_urls (
            kind VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            entity_id BIGINT UNSIGNED NOT NULL,
            slug VARCHAR(120) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            PRIMARY KEY(kind,entity_id), UNIQUE KEY landing_slug_unique(kind,slug)
        ) ENGINE=InnoDB`);
        const engines = await db.query(`SELECT TABLE_NAME AS name, ENGINE AS engine
            FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
            AND TABLE_NAME IN ('categories','brands','store_landing_urls')`, {type:QueryTypes.SELECT});
        if (engines.length !== 3 || engines.some(row => row.engine !== 'InnoDB')) {
            throw new Error('Landing registry and source tables must use InnoDB');
        }
        const columns = await db.query("SHOW FULL COLUMNS FROM store_landing_urls", {type:QueryTypes.SELECT});
        const expected = {kind:/^varchar\(8\)$/i,entity_id:/^bigint(?:\(\d+\))? unsigned$/i,slug:/^varchar\(120\)$/i};
        if (columns.length !== 3 || columns.some(c=>!expected[c.Field]?.test(c.Type) || c.Null !== 'NO' ||
            (c.Field !== 'entity_id' && c.Collation !== 'ascii_bin'))) throw new Error('Unexpected landing registry columns');
        const indexes = await db.query('SHOW INDEX FROM store_landing_urls', {type:QueryTypes.SELECT});
        const grouped = new Map();
        for (const row of indexes) {
            if (!grouped.has(row.Key_name)) grouped.set(row.Key_name, []);
            grouped.get(row.Key_name).push(row);
        }
        function exactUnique(name, fields) {
            const rows = (grouped.get(name) || []).sort((a,b) => Number(a.Seq_in_index)-Number(b.Seq_in_index));
            return rows.length === fields.length && rows.every((row,i) =>
                Number(row.Non_unique) === 0 && row.Column_name === fields[i] && row.Sub_part == null);
        }
        if (!exactUnique('PRIMARY', ['kind','entity_id'])) throw new Error('Unexpected landing registry primary key');
        if (!exactUnique('landing_slug_unique', ['kind','slug']) || grouped.size !== 2) {
            throw new Error('Unexpected landing registry indexes');
        }
        await db.transaction(async transaction => {
            const reserved = await db.query('SELECT kind,entity_id,slug FROM store_landing_urls FOR UPDATE',
                {type:QueryTypes.SELECT,transaction});
            if (reserved.some(row => !Object.hasOwn(namespaces,row.kind) || !/^[1-9]\d*$/.test(String(row.entity_id)) ||
                typeof row.slug !== 'string' || row.slug.length > 120 || !slugPattern.test(row.slug))) {
                throw new Error('Invalid existing landing reservation');
            }
            for (const [kind, table] of Object.entries(namespaces)) {
                const missing = await db.query(`SELECT e.id,e.name FROM ${table} e LEFT JOIN store_landing_urls u
                    ON u.kind=? AND u.entity_id=e.id WHERE u.entity_id IS NULL ORDER BY e.id FOR UPDATE`,
                    { replacements: [kind], type: QueryTypes.SELECT, transaction });
                for (const entity of missing) await reserveSlug(db, transaction, kind, entity);
                const [result] = await db.query(`SELECT COUNT(*) AS missing FROM ${table} e LEFT JOIN store_landing_urls u
                    ON u.kind=? AND u.entity_id=e.id WHERE u.entity_id IS NULL`,
                    {replacements:[kind],type:QueryTypes.SELECT,transaction});
                if (Number(result.missing) !== 0) throw new Error('Incomplete landing identity backfill');
            }
        });
    },
    async down() {
        throw new Error('Retain the immutable landing URL registry during application rollback');
    }
};
