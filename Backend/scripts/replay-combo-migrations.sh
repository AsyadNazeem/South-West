#!/usr/bin/env bash
set -euo pipefail

ROOT="$(mktemp -d /tmp/sw-combo-replay.XXXXXXXX)"
SOCKET="$ROOT/mysql.sock"
DATA="$ROOT/data"
DB="sw_combo_replay_$(openssl rand -hex 8)"
PID=""

cleanup() {
    if [ -n "$PID" ]; then
        kill "$PID" 2>/dev/null || true
        wait "$PID" 2>/dev/null || true
    fi
    rm -rf "$ROOT"
}

trap cleanup EXIT

mkdir -p "$DATA"

mysqld --no-defaults \
    --initialize-insecure \
    --datadir="$DATA" \
    > "$ROOT/init.log" 2>&1

mysqld --no-defaults \
    --datadir="$DATA" \
    --socket="$SOCKET" \
    --pid-file="$ROOT/mysql.pid" \
    --skip-networking \
    --mysqlx=OFF \
    --log-error="$ROOT/mysql.log" &

PID=$!

for i in $(seq 1 60); do
    if mysqladmin --no-defaults \
        --socket="$SOCKET" \
        --protocol=SOCKET \
        -u root ping >/dev/null 2>&1; then
        break
    fi
    sleep 1
done

MYSQL=(mysql --no-defaults --protocol=SOCKET --socket="$SOCKET" -u root)

NETWORK="$("${MYSQL[@]}" -Nse 'SELECT @@skip_networking')"
ACTUAL_DATA="$("${MYSQL[@]}" -Nse 'SELECT @@datadir')"

[ "$NETWORK" = "1" ]
[ "$(cd "$ACTUAL_DATA" && pwd -P)" = "$(cd "$DATA" && pwd -P)" ]

"${MYSQL[@]}" -e "CREATE DATABASE \`$DB\` CHARACTER SET utf8mb4"

export NODE_ENV=test
export REPLAY_SOCKET="$SOCKET"
export REPLAY_DATABASE="$DB"

node <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { Sequelize } = require('sequelize');

async function main() {
    const socket = process.env.REPLAY_SOCKET;
    const database = process.env.REPLAY_DATABASE;

    assert.match(socket,
        /^\/(?:private\/)?tmp\/sw-combo-replay\.[A-Za-z0-9]+\/mysql\.sock$/);

    assert.match(database,
        /^sw_combo_replay_[0-9a-f]{16}$/);

    const db = new Sequelize(database, 'root', '', {
        dialect: 'mysql',
        dialectOptions: { socketPath: socket },
        logging: false
    });

    try {
        await db.authenticate();

        const [[identity]] = await db.query(
            'SELECT DATABASE() AS db, @@skip_networking AS isolated'
        );

        assert.equal(identity.db, database);
        assert.equal(Number(identity.isolated), 1);

        const directory = path.resolve('src/migrations');

        const files = fs.readdirSync(directory)
            .filter(name => name.endsWith('.js'))
            .sort();

        await db.query(`
            CREATE TABLE SequelizeMeta (
                name VARCHAR(255) NOT NULL PRIMARY KEY
            )
        `);

        console.log(`Replaying ${files.length} migrations`);

        for (const [index, name] of files.entries()) {
            console.log(`[${index + 1}/${files.length}] ${name}`);

            const migration = require(path.join(directory, name));

            // Reconcile permission seed data with historical chronology.
            if (name === '20260930064153-add-customers-delete-permission.js') {
                await db.transaction(async transaction => {
                    await db.query(`
                        DELETE rp FROM role_permissions rp
                        INNER JOIN permissions p
                            ON p.id = rp.permission_id
                        WHERE p.name = 'customers.delete'
                    `, { transaction });

                    await db.query(`
                        DELETE FROM permissions
                        WHERE name = 'customers.delete'
                    `, { transaction });
                });

                console.log('  Historical customers.delete dependency reconciled');
            }

            await migration.up(db.getQueryInterface(), Sequelize);

            // Reproduce the original authorization bootstrap.
            if (name === '20260927180636-create-role-permissions.js') {
                const seedDirectory = path.resolve('src/seeders');

                const seeders = [
                    '20260927175105-initial-roles.js',
                    '20260927175250-initial-permissions.js',
                    '20260927180158-initial-role-permissions.js'
                ];

                for (const seedName of seeders) {
                    console.log(`  SEEDING: ${seedName}`);

                    const seeder = require(
                        path.join(seedDirectory, seedName)
                    );

                    await seeder.up(
                        db.getQueryInterface(),
                        Sequelize
                    );
                }

                const [roles] = await db.query(
                    "SELECT id FROM roles WHERE name = 'Admin'"
                );

                assert.equal(roles.length, 1);

                console.log('  Authorization bootstrap verified');
            }

            await db.query(
                'INSERT INTO SequelizeMeta (name) VALUES (?)',
                { replacements: [name] }
            );
        }

        const [ledger] = await db.query(
            'SELECT name FROM SequelizeMeta ORDER BY name'
        );

        assert.deepEqual(ledger.map(row => row.name), files);

        for (const table of [
            'combo_inventory',
            'combo_inventory_reservations',
            'combo_inventory_movements',
            'combo_direct_checkout_sessions'
        ]) {
            await db.getQueryInterface().describeTable(table);
            console.log(`VERIFIED TABLE: ${table}`);
        }

        console.log('\nHISTORICAL MIGRATION REPLAY PASSED');
        console.log(`Applied migrations: ${ledger.length}`);

    } finally {
        await db.close();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
JS
