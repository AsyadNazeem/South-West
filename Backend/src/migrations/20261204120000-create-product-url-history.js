'use strict';

const TABLES = [
    'product_url_history',
    'product_url_retirements',
    'product_url_lifecycle_lock'
];

async function validateTable(q, table, columns, primaryKey) {
    const description = await q.describeTable(table);

    if (Object.keys(description).length !== Object.keys(columns).length) {
        throw new Error(`Unexpected column count in ${table}`);
    }

    for (const [name, expected] of Object.entries(columns)) {
        const column = description[name];

        if (!column) {
            throw new Error(`Missing column ${table}.${name}`);
        }

        const type = String(column.type)
            .toUpperCase()
            .replace(/\s+/g, ' ')
            .trim();

        if (!expected.type.test(type)) {
            throw new Error(`Unexpected type for ${table}.${name}: ${type}`);
        }

        if (Boolean(column.allowNull) !== expected.nullable) {
            throw new Error(`Unexpected nullability for ${table}.${name}`);
        }
    }

    const indexes = await q.showIndex(table);
    const primary = indexes.find(index =>
        index.primary || index.name === 'PRIMARY'
    );

    const fields = primary
        ? primary.fields.map(field => field.attribute)
        : [];

    if (
        !primary ||
        !primary.unique ||
        JSON.stringify(fields) !== JSON.stringify(primaryKey)
    ) {
        throw new Error(`Unexpected primary key in ${table}`);
    }

    const [engines] = await q.sequelize.query(
        `SELECT ENGINE AS engine
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = :table`,
        { replacements: { table } }
    );

    if (
        engines.length !== 1 ||
        String(engines[0].engine).toUpperCase() !== 'INNODB'
    ) {
        throw new Error(`Expected InnoDB table: ${table}`);
    }

    return indexes;
}

async function verifyBackfill(q, transaction) {
    const [rows] = await q.sequelize.query(`
        SELECT COUNT(*) AS missing
        FROM items i
        LEFT JOIN product_url_history h
          ON h.public_id = i.public_id
         AND BINARY h.slug = BINARY i.slug
        WHERE h.public_id IS NULL
    `, { transaction });

    if (Number(rows[0].missing) !== 0) {
        throw new Error(
            `Incomplete product URL backfill: ${rows[0].missing} missing`
        );
    }
}

module.exports = {
    async up(q, T) {
        const tables = new Set(await q.showAllTables());

        if (!tables.has('product_url_history')) {
            await q.createTable('product_url_history', {
                public_id: {
                    type: T.CHAR(36),
                    primaryKey: true,
                    allowNull: false
                },
                slug: {
                    type: T.STRING(191).BINARY,
                    primaryKey: true,
                    allowNull: false
                },
                created_at: {
                    type: T.DATE,
                    allowNull: false
                }
            }, { engine: 'InnoDB' });
        }

        await validateTable(q, 'product_url_history', {
            public_id: { type: /^CHAR\(36\)/, nullable: false },
            slug: { type: /^VARCHAR\(191\)/, nullable: false },
            created_at: { type: /^DATETIME/, nullable: false }
        }, ['public_id', 'slug']);

        const [slugColumns] = await q.sequelize.query(`
            SELECT COLLATION_NAME AS collation
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = 'product_url_history'
              AND COLUMN_NAME = 'slug'
        `);

        if (
            slugColumns.length !== 1 ||
            !/_bin$/i.test(String(slugColumns[0].collation))
        ) {
            throw new Error('Product URL history requires binary slug collation');
        }

        if (!tables.has('product_url_retirements')) {
            await q.createTable('product_url_retirements', {
                public_id: {
                    type: T.CHAR(36),
                    primaryKey: true,
                    allowNull: false
                },
                replacement_public_id: {
                    type: T.CHAR(36),
                    allowNull: true
                },
                retired_by: {
                    type: T.BIGINT.UNSIGNED,
                    allowNull: false
                },
                retired_at: {
                    type: T.DATE,
                    allowNull: false
                }
            }, { engine: 'InnoDB' });
        }

        const indexes = await validateTable(
            q,
            'product_url_retirements',
            {
                public_id: { type: /^CHAR\(36\)/, nullable: false },
                replacement_public_id: {
                    type: /^CHAR\(36\)/,
                    nullable: true
                },
                retired_by: {
                    type: /^BIGINT(?:\(\d+\))? UNSIGNED$/,
                    nullable: false
                },
                retired_at: { type: /^DATETIME/, nullable: false }
            },
            ['public_id']
        );

        const replacementIndex = indexes.find(index =>
            index.name === 'idx_product_url_replacement'
        );

        if (replacementIndex) {
            if (
                replacementIndex.unique ||
                replacementIndex.fields.length !== 1 ||
                replacementIndex.fields[0].attribute !==
                    'replacement_public_id'
            ) {
                throw new Error('Invalid product replacement index');
            }
        } else {
            await q.addIndex(
                'product_url_retirements',
                ['replacement_public_id'],
                { name: 'idx_product_url_replacement' }
            );
        }

        if (!tables.has('product_url_lifecycle_lock')) {
            await q.createTable('product_url_lifecycle_lock', {
                id: {
                    type: T.INTEGER.UNSIGNED,
                    primaryKey: true,
                    allowNull: false
                }
            }, { engine: 'InnoDB' });
        }

        await validateTable(q, 'product_url_lifecycle_lock', {
            id: {
                type: /^(?:INT|INTEGER)(?:\(\d+\))? UNSIGNED$/,
                nullable: false
            }
        }, ['id']);

        await q.sequelize.transaction(async transaction => {
            await q.sequelize.query(`
                INSERT INTO product_url_lifecycle_lock (id)
                VALUES (1)
                ON DUPLICATE KEY UPDATE id=id
            `, { transaction });

            const [locks] = await q.sequelize.query(`
                SELECT id FROM product_url_lifecycle_lock
                FOR UPDATE
            `, { transaction });

            if (locks.length !== 1 || Number(locks[0].id) !== 1) {
                throw new Error('Invalid lifecycle lock contents');
            }

            await q.sequelize.query(`
                INSERT INTO product_url_history
                    (public_id, slug, created_at)
                SELECT public_id, slug, CURRENT_TIMESTAMP
                FROM items
                ON DUPLICATE KEY UPDATE
                    created_at = product_url_history.created_at
            `, { transaction });
            await verifyBackfill(q, transaction);
        });
    },

    async down() {
        throw new Error(
            'Automatic rollback is disabled for product URL lifecycle tables. ' +
            'Retain the additive schema during application rollback. ' +
            'Schema removal requires a separately reviewed recovery procedure.'
        );
    }
};
