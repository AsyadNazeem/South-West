#!/usr/bin/env bash
set -euo pipefail

for client in mysqld mysqladmin mysql; do command -v "$client" >/dev/null; done
root="$(cd "$(dirname "$0")/.." && pwd)"
temporary="$(mktemp -d /tmp/sw-combo-db.XXXXXXXX)"
socket="$temporary/mysql.sock"
suffix="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
database="sw_combo_test_$suffix"
guard_database="sw_combo_guard_$suffix"
consumer_suffix="$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
consumer_database="sw_combo_test_$consumer_suffix"
author_database="sw_combo_test_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
catalogue_database="sw_combo_test_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
server_pid=
cleanup() {
    if [[ -n "$server_pid" ]] && kill -0 "$server_pid" 2>/dev/null; then
        mysqladmin --no-defaults --protocol=socket --socket="$socket" -uroot shutdown >/dev/null 2>&1 || kill "$server_pid" 2>/dev/null || true
        wait "$server_pid" 2>/dev/null || true
    fi
    rm -rf -- "$temporary"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "$temporary/data"
mysqld --no-defaults --initialize-insecure --datadir="$temporary/data" --log-error="$temporary/mysql.log"
mysqld --no-defaults --datadir="$temporary/data" --socket="$socket" --pid-file="$temporary/mysql.pid" \
    --log-error="$temporary/mysql.log" --skip-networking --mysqlx=OFF &
server_pid=$!
for _ in $(seq 1 100); do
    if mysqladmin --no-defaults --protocol=socket --socket="$socket" -uroot ping >/dev/null 2>&1; then break; fi
    if ! kill -0 "$server_pid" 2>/dev/null; then cat "$temporary/mysql.log" >&2; exit 1; fi
    sleep 0.1
done
identity="$(mysql --no-defaults --protocol=socket --socket="$socket" -uroot -NB -e 'SELECT @@socket, @@datadir, @@skip_networking')"
IFS=$'\t' read -r actual_socket actual_dir networking_disabled <<<"$identity"
[[ "$actual_socket" -ef "$socket" && "$actual_dir" -ef "$temporary/data" && "$networking_disabled" == 1 ]]
mysql --no-defaults --protocol=socket --socket="$socket" -uroot -e "CREATE DATABASE $database; CREATE DATABASE $guard_database; CREATE DATABASE $consumer_database; CREATE DATABASE $author_database; CREATE DATABASE $catalogue_database"
cd "$root"
NODE_ENV=test COMBO_TEST_SOCKET="$socket" COMBO_TEST_DATABASE="$database" COMBO_GUARD_DATABASE="$guard_database" \
    COMBO_CONSUMER_DATABASE="$consumer_database" COMBO_AUTHOR_DATABASE="$author_database" COMBO_CATALOGUE_DATABASE="$catalogue_database" \
    node --test src/tests/comboStockAllocation.mysql.test.js src/tests/comboInventoryConsumers.mysql.test.js src/tests/comboOfferAdmin.mysql.test.js src/tests/comboOfferCatalogue.mysql.test.js
