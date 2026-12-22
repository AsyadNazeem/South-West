# Guarded Git-based production preparation

Production activation is gated on fresh compatibility evidence, real catalogue outputs, accepted private LiteSpeed rehearsal and explicit approval. Run these preparation commands only as an authorized operator using a private Git checkout. Do not check out directly into either live root.

~~~sh
set -eu
umask 077
REPO=/home/southwes/southwest-production-reconciliation
BRANCH=release/seo-phase3-20261222
: "${APPROVED_SHA:?Set the exact reviewed GitHub commit SHA}"
git -C "$REPO" fetch --no-tags origin "refs/heads/$BRANCH"
test "$(git -C "$REPO" rev-parse 'FETCH_HEAD^{commit}')" = "$APPROVED_SHA"
test "$(git -C "$REPO" show -s --format=%P "$APPROVED_SHA")" = d477e650a8c6881916c538950150171941237ce8
JOB=$(mktemp -d /home/southwes/southwest-releases/seo-20261222.XXXXXXXX)
git -C "$REPO" worktree add --detach "$JOB/source" "$APPROVED_SHA"
cd "$JOB/source/Frontend/Customer"
npm ci
# Apply only the approved existing public Customer build settings.
# Pin the production catalogue origin and confirm the deployed variant setting.
: "${VITE_API_URL:?Use the approved public production API}"
case "$VITE_API_URL" in https://southwest.lk/api|https://api.southwest.lk/api) ;; *) exit 1;; esac
test -z "${SW_PRODUCT_RESOLVER_LOOPBACK_PORT:-}"
SW_SEO_STRICT_REFRESH=1 npm run build
python3 scripts/shop_crawl.py dist
df -h "$JOB" /home/southwes/public_html
df -i "$JOB" /home/southwes/public_html
LIVE=/home/southwes/public_html
python3 tools/customer_release.py inventory dist "$LIVE" > "$JOB/production-inventory.json"
python3 tools/customer_release.py prepare dist "$LIVE" "$JOB/transaction"
python3 tools/customer_release.py restore-preview "$JOB/transaction" "$JOB/restore-preview"
~~~

Use independently reviewed --reviewed-catalog and --reviewed-landings if the helper requires them. Check catalogue freshness independently and preserve all generated manifests privately. Check owner, mode, bytes and hashes. Reserve at least 1 GiB or the measured need plus margin, whichever is larger. Prepare and restore-preview do not activate production.

At the separate authorized activation, deploy the reviewed single Backend file first with verified checksum, backup and service-specific approval, then Customer assets, shells and PHP gateways before the merged routing configuration. Use only the existing guarded cPanel publisher and recovery mechanism under the Customer and SEO locks. Confirm host acceptance, cron coordination and approved switch of the SEO source pointer with the operator. There is no unconditional live copy command in this runbook. Stop if any live before-image, ownership or protected route differs.
