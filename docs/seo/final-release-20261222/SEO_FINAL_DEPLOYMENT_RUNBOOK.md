# Controlled live SEO release

The operator selected controlled live verification. A separate private LiteSpeed rehearsal is optional. Production differs from local PHP/fixture hosting, so rewrite termination, handler propagation, proxy flags, custom errors and caching remain live risks. Require an approved window, a rollback operator, and explicit activation approval after preflight. The commands in the first two sections prepare evidence only.

## 1. Operator prerequisites and private source

The operator confirmed cleanup and fresh backups are complete. Checksums passed for all 10 filesystem archives and the production database export with 141 table definitions. Reuse that evidence; check that the backup locations and rollback operator remain available. Confirm at least 1 GiB free or the measured staging and recovery need with margin, whichever is greater. Confirm no other publication or maintenance is active. Keep all six cron definitions, protected feeds, media and uploads unchanged.

~~~sh
set -eu
umask 077
REPO=/home/southwes/southwest-production-reconciliation
LIVE=/home/southwes/public_html
BACKEND=/home/southwes/southwest-backend
POINTER=/home/southwes/southwest-seo-current
NODE=/home/southwes/nodevenv/southwest-backend/26/bin/node
BRANCH=release/seo-phase3-20261222
: "${APPROVED_SHA:?Set the reviewed release commit from the GitHub handoff}"
git -C "$REPO" fetch --no-tags origin "refs/heads/$BRANCH"
test "$(git -C "$REPO" rev-parse 'FETCH_HEAD^{commit}')" = "$APPROVED_SHA"
git -C "$REPO" merge-base --is-ancestor 815f179734b3b625150d5b5c04951e4b41ea0643 "$APPROVED_SHA"
JOB=$(mktemp -d /home/southwes/southwest-releases/seo-live.XXXXXXXX)
git -C "$REPO" worktree add --detach "$JOB/source" "$APPROVED_SHA"
SOURCE="$JOB/source/Frontend/Customer"
export PATH="$(dirname "$NODE"):$PATH" SW_SEO_NODE="$NODE"
export SW_SEO_LOCK=/home/southwes/southwest-customer-publish.lock
export SW_SEO_PUBLISHER_LOCK=/home/southwes/.public_html-seo-publisher.lock
export SW_SEO_RECOVERY_ROOT=/home/southwes/.public_html-seo-recovery
node --version
python3 --version
php --version
test -L "$POINTER"
readlink "$POINTER" > "$JOB/previous-source"
df -h "$JOB" "$LIVE"
df -i "$JOB" "$LIVE"
~~~

## 2. Build and validate

Before preparing a payload, run the [exact read-only hosting merge check](SEO_FINAL_HOSTING_COMPATIBILITY.md#exact-production-compatibility-correction). Use a new private job pinned to the corrected release. Keep the earlier diagnostic job as evidence.

Use the approved existing **public** Customer build settings, including the actual API, media, consent, Pixel, CAPI browser matching, GTM and authentication settings. Preserve the Backend environment. No synthetic credentials or staging flags belong in the candidate. The variant mode below is for the existing variant-enabled live storefront. Capture public pre-activation smoke evidence using the [live checklist](SEO_FINAL_LIVE_VERIFICATION.md).

~~~sh
cd "$SOURCE"
: "${VITE_API_URL:?Load approved public production frontend settings first}"
case "$VITE_API_URL" in https://southwest.lk/api|https://api.southwest.lk/api) ;; *) exit 1;; esac
test -z "${SW_PRODUCT_RESOLVER_LOOPBACK_PORT:-}"
npm ci
npm test
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tools/tests
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p '*publication_test.py'
SW_SEO_STRICT_REFRESH=1 SW_SEO_VARIANT_SNAPSHOTS=1 npm run build
php -l dist/product-route.php
php -l dist/landing-route.php
php -l dist/storefront-seo-route.php
python3 scripts/shop_crawl.py dist
# Set these to absolute private paths after independently reviewing all three inventories.
: "${REVIEWED_CATALOG:?Set the independently reviewed canonical product path list}"
: "${REVIEWED_LANDINGS:?Set the independently reviewed entities and memberships}"
: "${REVIEWED_VARIANT_MIGRATIONS:?Set the exact independently reviewed variant moves}"
DIST=${DIST:-"$SOURCE/dist"}
set -- --reviewed-catalog "$REVIEWED_CATALOG" --reviewed-landings "$REVIEWED_LANDINGS" --reviewed-variant-migrations "$REVIEWED_VARIANT_MIGRATIONS"
python3 tools/customer_release.py inventory "$DIST" "$LIVE" "$@" > "$JOB/production-inventory.json"
python3 tools/customer_release.py prepare "$DIST" "$LIVE" "$JOB/transaction" "$@"
python3 tools/customer_release.py restore-preview "$JOB/transaction" "$JOB/restore-preview"
python3 tools/customer_live_transaction.py seal "$JOB/transaction" | tee "$JOB/customer-seal"
sha256sum "$LIVE/.htaccess" "$JOB/transaction/merged.htaccess"
~~~

This release requires the three independently reviewed files. See the [exact migration format and artifact reuse rules](SEO_FINAL_VARIANT_SLUG_MIGRATION.md). For releases with no variant relocations, omit the variant migration option entirely. Review every planned retirement and inspect the private payload, merged directives, backup hashes and actual live modes. Recheck price, availability, variants, highlights and featured combos against the current public catalogue; recapture if it changes materially. Keep build-only metadata private. Any unrecognized .htaccess directives require the [read-only follow-up](SEO_FINAL_HOSTING_COMPATIBILITY.md). Do not override the merger. Keep the approved release directory available to the scheduled SEO source pointer.

## 3. Selective activation after explicit approval

Use an operator-confirmed executable for the existing Backend reload and health procedure. It must reload only the production Backend, never the catalogue worker. Record the approval and verify that the restore procedure and both on-call owners are ready before entering this block. If a Backend update is already present, verify its approved checksum and stop to record its actual rollback ownership rather than running the following before-image operation.

~~~sh
: "${ACTIVATION_APPROVAL:?Record the explicit operator approval reference}"
: "${BACKEND_RELOAD:?Set the absolute approved Backend-only reload executable}"
test -x "$BACKEND_RELOAD"
test "$BACKEND_RELOAD" = "$(realpath "$BACKEND_RELOAD")"
LIVE_COMBO="$BACKEND/src/services/comboOfferCatalogue.js"
NEXT_COMBO="$JOB/source/Backend/src/services/comboOfferCatalogue.js"
BEFORE_COMBO=9412e50a7ad98526f5a303715f1f9a9e73492d871aeeb9c2901f0f2ff4226346
AFTER_COMBO=f873dbd6d52dba4eca71a4b8a6d7d571ad56c92c8789b8fc1bc1421df5e4093c
check_sha() { printf '%s  %s\n' "$1" "$2" | sha256sum -c -; }
test ! -L "$LIVE_COMBO"
test "$(stat -c %u "$LIVE_COMBO")" = "$(id -u)"
test "$(realpath "$LIVE_COMBO")" = "$LIVE_COMBO"
check_sha "$BEFORE_COMBO" "$LIVE_COMBO"
check_sha "$AFTER_COMBO" "$NEXT_COMBO"
"$NODE" --check "$NEXT_COMBO"
cp -p "$LIVE_COMBO" "$JOB/comboOfferCatalogue.before.js"
check_sha "$BEFORE_COMBO" "$JOB/comboOfferCatalogue.before.js"
replace_combo() {
  check_sha "$2" "$3" || return
  check_sha "$4" "$1" || return
  test ! -L "$3" || return
  local_pending=$(mktemp "$(dirname "$3")/.seo-combo.XXXXXXXX") || return
  if ! cp -p "$1" "$local_pending" || ! chmod --reference="$3" "$local_pending" || ! check_sha "$2" "$3" ||
     ! check_sha "$4" "$local_pending" || ! mv -f "$local_pending" "$3"; then
    return 1
  fi
  check_sha "$4" "$3"
}
replace_combo "$NEXT_COMBO" "$BEFORE_COMBO" "$LIVE_COMBO" "$AFTER_COMBO"
test -f "$JOB/comboOfferCatalogue.before.js"
"$BACKEND_RELOAD"
# Compare public Backend and featured-combo health before continuing.
~~~

Set any failed Backend verification aside for the immediate Backend rollback in the rollback runbook. After Backend health is confirmed:

~~~sh
SEAL=$(cat "$JOB/customer-seal")
PREVIOUS=$(cat "$JOB/previous-source")
customer_transaction() {
  python3 "$SOURCE/tools/customer_live_transaction.py" "$1" "$JOB/transaction" \
    --live "$LIVE" --seal "$SEAL" --pointer "$POINTER" --previous "$PREVIOUS" --candidate "$SOURCE"
}
customer_transaction activate
~~~

The Customer helper takes the existing refresh and publisher locks in order, refuses unfinished SEO work and checks all current hashes before writing. It installs assets and gateways before pages and merged routing, switches the SEO pointer under the same locks and attempts immediate recovery on handled failure. Follow the live checklist immediately. For a hard interruption or failed smoke check, use the [rollback runbook](SEO_FINAL_ROLLBACK_RUNBOOK.md).
