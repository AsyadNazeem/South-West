#!/usr/bin/env bash
set -euo pipefail

[[ "${BASH_SOURCE[0]}" == "$0" ]] || { echo "Run this script as a process; do not source it into a shell." >&2; return 1 2>/dev/null || exit 1; }

backend_dir="$(cd "$(dirname "$0")/.." && pwd)"
repo_root="$(cd "$backend_dir/.." && pwd)"
expected_branch="integration/complete-project"

[[ "$(git -C "$repo_root" rev-parse --show-toplevel)" == "$repo_root" ]] || { echo "Not in the South West repository." >&2; exit 1; }
[[ "$(git -C "$repo_root" branch --show-current)" == "$expected_branch" ]] || { echo "Expected branch $expected_branch." >&2; exit 1; }

origin="${1:-}"
if [[ -z "$origin" ]]; then
  read -r -p "Current temporary HTTPS tunnel origin: " origin
fi
node - "$origin" <<'NODE'
const url = new URL(process.argv[2]);
if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !url.hostname.endsWith('.trycloudflare.com')) {
  throw new Error('Tunnel origin must be an HTTPS Cloudflare Quick Tunnel origin.');
}
if (url.hostname === 'api.southwest.lk' || url.hostname === 'southwest.lk' || url.hostname.endsWith('.southwest.lk')) {
  throw new Error('Production callback origins are not permitted.');
}
NODE

export PAYABLE_ORIGIN_DOMAIN="$origin"
export PAYABLE_SANDBOX_CALLBACK_ORIGIN="$origin"
export PAYABLE_RETURN_URL="${PAYABLE_RETURN_URL:-$origin/payment-result}"
export PAYABLE_WEBHOOK_URL="${PAYABLE_WEBHOOK_URL:-$origin/api/gateway/webhooks/payment}"
export PAYABLE_LOGO_URL="$origin/SWLogo.png"
# Refunds are outside this acceptance. Keep any later callback sandbox-scoped
# and deliberately unmapped by the forwarder, so it fails closed if misused.
export PAYABLE_REFUND_WEBHOOK_URL="$origin/api/gateway/webhooks/refund-disabled"
# Activation flags exist only in this script process and the explicitly printed
# local backend command. No environment file is changed.
export NODE_ENV=development
export PAYABLE_ENABLED=true
export PAYABLE_APPLICATION_ENABLED=true
export PAYABLE_TRANSPORT=jsdk
export PAYABLE_SDK_ENABLED=true
export PAYABLE_ENVIRONMENT=sandbox
export PAYABLE_ADMIN_ENABLED=true
export PAYABLE_SANDBOX_CHECKOUT_ENABLED=true
export PAYABLE_SANDBOX_SETTLEMENT_ENABLED=true
export SANDBOX_DISABLE_EMAILS=true

cd "$backend_dir"
node <<'NODE'
require('dotenv').config({ quiet: true });
if (require('./src/config/stagingEnvironment').requiresStagingProtection()) throw new Error('STAGING_SANDBOX_ACTIVATION_BLOCKED');
const { readPayableConfig } = require('./src/config/payableConfig');
const { sequelize } = require('./src/models');
const { verifySandboxDatabaseIdentity } = require('./src/config/payableSandboxDatabaseIdentity');
(async () => {
  const required = [
    'NODE_ENV', 'PAYABLE_ENABLED', 'PAYABLE_APPLICATION_ENABLED', 'PAYABLE_TRANSPORT', 'PAYABLE_SDK_ENABLED',
    'PAYABLE_ENVIRONMENT', 'PAYABLE_ADMIN_ENABLED', 'PAYABLE_SANDBOX_CHECKOUT_ENABLED',
    'PAYABLE_SANDBOX_SETTLEMENT_ENABLED', 'SANDBOX_DISABLE_EMAILS', 'PAYABLE_BASE_URL',
    'PAYABLE_ORIGIN_DOMAIN', 'PAYABLE_SANDBOX_CALLBACK_ORIGIN',
    'PAYABLE_RETURN_URL', 'PAYABLE_WEBHOOK_URL', 'PAYABLE_REFUND_WEBHOOK_URL',
    'PAYABLE_LOGO_URL',
    'PAYABLE_BUSINESS_KEY', 'PAYABLE_BUSINESS_TOKEN', 'PAYABLE_MERCHANT_KEY',
    'PAYABLE_MERCHANT_TOKEN', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER'
  ];
  for (const name of required) if (!process.env[name]) throw new Error('Required setting is missing: ' + name);
  if (process.env.NODE_ENV !== 'development' || process.env.PAYABLE_ENABLED !== 'true' ||
      process.env.PAYABLE_APPLICATION_ENABLED !== 'true' || process.env.PAYABLE_TRANSPORT !== 'jsdk' ||
      process.env.PAYABLE_SDK_ENABLED !== 'true' ||
      process.env.PAYABLE_ENVIRONMENT !== 'sandbox' || process.env.PAYABLE_ADMIN_ENABLED !== 'true' ||
      process.env.PAYABLE_SANDBOX_CHECKOUT_ENABLED !== 'true' ||
      process.env.PAYABLE_SANDBOX_SETTLEMENT_ENABLED !== 'true' ||
      process.env.SANDBOX_DISABLE_EMAILS !== 'true' || process.env.PAYABLE_LIVE_ENABLED === 'true') {
    throw new Error('Development sandbox activation flags are incomplete or live mode is enabled');
  }
  if (!['127.0.0.1', 'localhost'].includes(process.env.DB_HOST) ||
      Number(process.env.DB_PORT) !== 3306 || process.env.DB_NAME !== 'south_west') {
    throw new Error('Only the expected local south_west database is eligible');
  }
  const config = readPayableConfig(process.env);
  if (config.environment !== 'sandbox' || config.origin !== 'https://sandboxipgpayment.payable.lk') throw new Error('Sandbox provider configuration mismatch');
  if (process.env.PAYABLE_SANDBOX_CALLBACK_ORIGIN !== config.originDomain) throw new Error('PAYABLE_SANDBOX_CALLBACK_ORIGIN must match the supplied tunnel origin');
  for (const [name, value] of Object.entries({ PAYABLE_RETURN_URL: config.returnUrl, PAYABLE_WEBHOOK_URL: config.webhookUrl, PAYABLE_REFUND_WEBHOOK_URL: config.refundWebhookUrl })) {
    const url = new URL(value);
    if (url.origin !== config.originDomain || url.hostname.endsWith('.southwest.lk')) throw new Error(name + ' must use the supplied non-production tunnel origin');
  }
  if (new URL(config.returnUrl).pathname !== '/payment-result') throw new Error('PAYABLE_RETURN_URL must use /payment-result');
  const logoUrl = new URL(process.env.PAYABLE_LOGO_URL);
  if (logoUrl.origin !== config.originDomain || logoUrl.pathname !== '/SWLogo.png' || logoUrl.search || logoUrl.hash) throw new Error('PAYABLE_LOGO_URL must use the sandbox tunnel logo asset');
  if (new URL(config.webhookUrl).pathname !== '/api/gateway/webhooks/payment') throw new Error('PAYABLE_WEBHOOK_URL must use the fixed payment webhook path');
  await verifySandboxDatabaseIdentity(sequelize, process.env);
  let applied = new Set();
  try {
    const [rows] = await sequelize.query('SELECT name FROM SequelizeMeta');
    applied = new Set(rows.map(row => row.name));
  } catch {
    // A fresh migration ledger means all repository migrations are pending;
    // the allowlist below will then stop before applying unrelated changes.
  }
  const fs = require('node:fs');
  const pending = fs.readdirSync('./src/migrations').filter(name => name.endsWith('.js') && !applied.has(name)).sort();
  console.log('Pending migration names:');
  if (!pending.length) console.log('(none)');
  for (const name of pending) console.log(name);
  const allow = new Set([
    '20261210180000-create-gateway-lifecycle.js',
    '20261210190000-create-gateway-payment-evidence.js',
    '20261210200000-create-gateway-refund-evidence.js',
    '20261210210000-create-gateway-recovery-tokens.js',
    '20261210220000-create-gateway-reconciliation.js',
    '20261211010000-create-gateway-invoice-records.js',
    '20261211120000-add-gateway-attempt-provenance.js',
    '20261211130000-create-gateway-recovery-audit.js'
  ]);
  if (pending.some(name => !allow.has(name))) throw new Error('Unrelated pending migrations exist; review them separately before activation.');
  await sequelize.close();
})().catch(error => { console.error(error.message); process.exitCode = 1; });
NODE

echo "Local services must be started manually after review:"
echo "  Backend: (cd '$backend_dir' && NODE_ENV=development PAYABLE_ENABLED=true PAYABLE_APPLICATION_ENABLED=true PAYABLE_TRANSPORT=jsdk PAYABLE_SDK_ENABLED=true PAYABLE_ENVIRONMENT=sandbox PAYABLE_LIVE_ENABLED=false PAYABLE_SANDBOX_CHECKOUT_ENABLED=true PAYABLE_SANDBOX_SETTLEMENT_ENABLED=true PAYABLE_ADMIN_ENABLED=true SANDBOX_DISABLE_EMAILS=true PAYABLE_ORIGIN_DOMAIN='$origin' PAYABLE_SANDBOX_CALLBACK_ORIGIN='$origin' PAYABLE_RETURN_URL='$PAYABLE_RETURN_URL' PAYABLE_WEBHOOK_URL='$PAYABLE_WEBHOOK_URL' PAYABLE_REFUND_WEBHOOK_URL='$PAYABLE_REFUND_WEBHOOK_URL' PAYABLE_LOGO_URL='$PAYABLE_LOGO_URL' npm start)"
echo "  Webhook forwarder: (cd '$backend_dir' && node scripts/payable-sandbox-webhook.cjs)"
echo "  Temporary tunnel: cloudflared tunnel --url http://127.0.0.1:5002"
echo "  Customer: (cd '$repo_root/Frontend/Customer' && npm run dev -- --host localhost --port 5174)"
echo "  Admin: (cd '$repo_root/Frontend/Admin' && npm run dev -- --host 127.0.0.1 --port 5173)"
echo "  Backend gate probe (expected HTTP 503 while PAYable is disabled): curl --include --max-time 2 http://127.0.0.1:5001/api/gateway/guest/orders/1/status"
echo "  Customer/admin probes: curl --fail http://localhost:5174/ and curl --fail http://localhost:5173/"
echo "The webhook forwarder listens only on 127.0.0.1:5002; publish only its documented fixed callback paths through the temporary tunnel."
probe() {
  local name="$1" url="$2" expected="$3" code
  code="$(curl --silent --show-error --max-time 2 --output /dev/null --write-out '%{http_code}' "$url" 2>/dev/null || true)"
  if [[ "$code" == "$expected" ]]; then echo "$name: healthy (HTTP $code)"; else echo "$name: unavailable or unexpected (HTTP ${code:-000})"; fi
}
probe "Backend (disabled gateway response)" "http://127.0.0.1:5001/api/gateway/guest/orders/1/status" "503"
probe "Customer frontend" "http://localhost:5174/" "200"
probe "Admin frontend" "http://localhost:5173/" "200"
probe "Webhook forwarder return path" "http://127.0.0.1:5002/payment-result" "303"
probe "Webhook forwarder sandbox logo" "http://127.0.0.1:5002/SWLogo.png" "200"

read -r -p "Type APPLY to apply only the listed pending gateway migrations to local south_west: " confirmation
[[ "$confirmation" == APPLY ]] || { echo "No migration applied."; exit 0; }
npx sequelize-cli db:migrate --to 20261211130000-create-gateway-recovery-audit.js

echo "Sandbox flags are scoped to this process only. Disable by stopping each process with Ctrl-C and unsetting PAYABLE_* activation variables. Never save them to an environment file."
