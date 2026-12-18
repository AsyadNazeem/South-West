#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
mysql_server="$(command -v mysqld || true)"
mysql_admin="$(command -v mysqladmin || true)"
mysql_client="$(command -v mysql || true)"
if [[ -z "$mysql_server" && -x /opt/homebrew/bin/mysqld ]]; then mysql_server=/opt/homebrew/bin/mysqld; fi
if [[ -z "$mysql_admin" && -x /opt/homebrew/bin/mysqladmin ]]; then mysql_admin=/opt/homebrew/bin/mysqladmin; fi
if [[ -z "$mysql_client" && -x /opt/homebrew/bin/mysql ]]; then mysql_client=/opt/homebrew/bin/mysql; fi
if [[ -z "$mysql_server" || -z "$mysql_admin" || -z "$mysql_client" ]]; then
  echo "Required disposable test tooling is missing: mysqld, mysqladmin and mysql are required." >&2
  exit 2
fi
case "$(git -C "$repo_root" branch --show-current)" in
  integration/complete-project|fix/payable-payment-lifecycle|release/combo-integration-20261218)
    ;;
  *)
    echo "Run this harness from an approved development branch." >&2
    exit 2
    ;;
esac
data_dir="$(mktemp -d /tmp/sw-pg6-db.XXXXXXXX)"
socket_path="$data_dir/mysql.sock"
pid_file="$data_dir/mysql.pid"
log_file="$data_dir/mysql.log"
test_database="pg6_test_$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
mysqld_pid=""
cleanup() {
  if [[ -n "$mysqld_pid" ]] && kill -0 "$mysqld_pid" 2>/dev/null; then
    "$mysql_admin" --no-defaults --protocol=socket --socket="$socket_path" -uroot shutdown >/dev/null 2>&1 || kill "$mysqld_pid" 2>/dev/null || true
    wait "$mysqld_pid" 2>/dev/null || true
  fi
  rm -rf -- "$data_dir"
}
trap cleanup EXIT INT TERM
mkdir -p "$data_dir/data"
"$mysql_server" --no-defaults --initialize-insecure --datadir="$data_dir/data" --log-error="$log_file"
"$mysql_server" --no-defaults --datadir="$data_dir/data" --socket="$socket_path" --pid-file="$pid_file" --log-error="$log_file" --skip-networking --mysqlx=OFF --bind-address=127.0.0.1 &
mysqld_pid=$!
for _ in $(seq 1 100); do
  if "$mysql_admin" --no-defaults --protocol=socket --socket="$socket_path" -uroot ping >/dev/null 2>&1; then break; fi
  if ! kill -0 "$mysqld_pid" 2>/dev/null; then cat "$log_file" >&2; exit 1; fi
  sleep 0.1
done
"$mysql_admin" --no-defaults --protocol=socket --socket="$socket_path" -uroot ping >/dev/null
identity=$("$mysql_client" --no-defaults --protocol=socket --socket="$socket_path" -uroot -NB -e "SELECT @@socket, @@datadir, @@skip_networking")
IFS=$'\t' read -r actual_socket actual_dir networking_disabled <<< "$identity"
[[ "$actual_socket" -ef "$socket_path" && "$actual_dir" -ef "$data_dir/data" && "$networking_disabled" == 1 ]] || exit 1
"$mysql_client" --no-defaults --protocol=socket --socket="$socket_path" -uroot -e "CREATE DATABASE \`$test_database\`"
export PG6_TEST_SOCKET="$socket_path"
export PG6_TEST_DATABASE="$test_database"
export GATEWAY_DISPOSABLE_TEST_RUNNER=true
export DB_HOST=localhost DB_PORT=3306 DB_NAME="$test_database" DB_USER=root DB_PASSWORD=
export NODE_ENV=test PAYABLE_ENABLED=false PAYABLE_APPLICATION_ENABLED=false
cd "$repo_root/Backend"
SALES_FIXTURE_SOCKET="$socket_path" node --test --test-concurrency=1 src/tests/gateway*.mysql.test.js src/tests/reportSales.mysql.test.js
