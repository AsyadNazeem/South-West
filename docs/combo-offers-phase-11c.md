# Phase 11C staging release readiness

**Recommendation — NOT READY FOR STAGING.** Local verification covers the Phase 11B implementation and approved stock recovery fallback. A staging release still requires approval and implementation of the protected runner branch and staging-only admission, rehearsal on the hosted MariaDB version, and a verified sandbox transport with authenticated terminal recovery before combo card is exposed.

## Implementation and protected manifest

The working tree includes the approved terminal recovery path. Eligible units return to the original allocation. If that allocation is ineligible, verified original online stock may return to the general pool and produces an append-only event. When stock eligibility cannot be established, recovery keeps the reservation and writes a reconciliation result. Recovery leaves physical on-hand quantities unchanged. The Phase 11B signed simulation covered guest and registered orders, successful, duplicate and late evidence, eligible release, inactive and archived offers, disabled variants and an ineligible location.

The earlier nine-entry proposal ended at the reservation component table and totalled 178. The append-only general release audit is entry ten. The 179-file replay report established the final order below, using the original roles seed after the roles-table migration.

| Order | Filename | File SHA-256 |
| ---: | --- | --- |
| 1 | `20261217150000-create-combo-offers.js` | `dfe979da96b2e1676b47c0d1ad3168dfcc47250cc7ed295f09f4e9e4e6ace7b8` |
| 2 | `20261217160000-add-combo-authoring-permissions.js` | `eab84902b91bb2ef23b11608d13428fb252875fab74badcf4b39a39f7220f96d` |
| 3 | `20261217161000-allow-atomic-combo-component-reordering.js` | `901075145f2dda1d7fb950c499cab5e2326c36b257818eac8851a90236db332c` |
| 4 | `20261217162000-add-combo-homepage-placement.js` | `484685d291c69784dfb79100ff9d7348effb8aa65bf5f5ddd4aedbf25541d05d` |
| 5 | `20261217163000-add-combo-variant-image.js` | `848e87f957f838265d5980cf3caab9fec6ac8c7b5d7fa884b6faeb1e1c948bbb` |
| 6 | `20261217164000-create-combo-cart-lines.js` | `42f87ef7fe28ee843ab9d71e73033cae47ab0c47ac90ae2288735d3411d26e24` |
| 7 | `20261217165000-add-combo-packaging-weight.js` | `f200f78b8b8aa35f225a63ffea52ad79da0dc5efa66951218a6d44f70c6f2cb6` |
| 8 | `20261217166000-create-combo-order-snapshots.js` | `1533ab5bf9d96e55dda71c34576372fe08da3c24b848e3162a3ebec175a7fb41` |
| 9 | `20261217167000-create-combo-card-reservation-components.js` | `b8484f30e960e889b2bd06107dc4766bbb367817ccf2002374f608904e2429f5` |
| 10 | `20261217170000-create-combo-card-general-release-events.js` | `18feb09e634a96700cb471fd5ed1326679874f8469af347b73633c6a21db2eff` |

The 169 historical files match Git HEAD byte for byte. Their sorted name-and-content aggregate is `9d2aa7a4b379f29746fa96274a35377d352f28df855ac82be97c9d5ac3fa553d`, the current protected value. The proposed 179-file aggregate is `c6a86fff8343082250ab7b953a2ef8fa382e297b16c90ad021fdeac6bb336aa7`. The proposed manifest diff keeps 155 legacy files and separates the 14 existing explicitly authorized gateway files from the 10-file Combo Offers suffix. Git apply preflight passed for the proposal. The protected runner has no file changes.

The manifest diff covers the inventory and digest for the current 179 files. It requires an independently reviewed runner branch before use. That branch must admit only a verified 169-entry historical ledger and these ten pending migrations in order. Keep legacy release logic bound to the historical gateway list. Inspect mode must reject unknown, partial or interrupted release states. Verify clean Combo Offers objects, compatible InnoDB parent keys, staging server and database identity, and existing gateway session/schema checks. Use a dedicated one-use `staging_combo_release_started` marker, reverify identity before each apply, record each completed migration and verify the final ledger, schema, foreign keys, audit triggers and permissions. Preserve markers and ledger on interruption. Any additional staging SQL admission migration requires its own hash, updated aggregate and separate approval.

## Staging-only admission proposal

| Surface | Required server-side decision |
| --- | --- |
| Admin read and drafts | Verify the staging runtime and database identity. Place the existing authoring routes behind the staging cohort and explicit permissions. Grant `combo_offers.view`, `combo_offers.create`, `combo_offers.update` and `combo_offers.archive` by role. |
| Publication | Require cohort, explicit `combo_offers.publish`, publication configuration and existing readiness checks. Keep archive, deactivation and audit controls. |
| Allocation | Require cohort, `combo_offers.allocate_stock`, `inventory.view` and `inventory.update`. Recheck staging database identity in the allocation transaction. The current positive-balance SQL trigger only permits socket-only fixtures. Add a separately reviewed additive migration with a staging database and connection-account restriction and the existing stock protections. Establish SQL client identity carefully because a trigger's `CURRENT_USER()` can describe its definer. A session variable supplied by the caller is insufficient. |
| Catalogue and COD | Mount catalogue, homepage, cart and checkout under a server-owned staging cohort. Use verified staging host and authenticated cohort enrollment, including a signed server-issued guest session if guest coverage is required. Keep customer/admin Directory Privacy, API host controls and noindex. Recheck staging identity for transaction writes. Keep normal development and production gates closed. |
| Sandbox card | Start disabled independently of COD. Require the same cohort and schema readiness, sandbox-only staging gateway admission, existing checkout eligibility and an approved authenticated terminal verifier. Keep live and the other disabled gateways off. |

Suggested configuration names for a subsequent change are `STAGING_COMBO_ENABLED` and `STAGING_COMBO_CARD_ENABLED`, both false by default. These flags are a proposal. They need a server implementation that additionally verifies the canonical deployment root, the staging hosts, `APP_ENV=staging`, and `verifyStagingDatabaseIdentity` against the dedicated database and principal. Any ambiguity closes admission. Keep test identities confined to disposable CI. Permit further deny tests for production, normal local DB, wrong credentials, spoofed forwarding headers, unauthorized users and disabled capabilities. Wire email suppression and noindex checks as acceptance criteria.

Store combo media in `/home/southwes/southwest-staging-storage/uploads-combo-private`, the sibling derived from the staging upload root. Use a private directory owned by the Passenger account, reject symlinks and prohibit direct HTTP serving. Draft/admin media uses authorized endpoints. Published images use the catalogue media endpoints and their publication/cohort checks. Back up this sibling separately from the regular upload tree.

## PAYable sandbox and recovery evidence

The checked-in staging runbook specifies COD-only defaults. The source supports guarded SDK and Direct API sandbox eligibility. Neither the live server’s environment nor its currently deployed commit was inspected. The checked-in staging runbook records SDK authentication returning HTTP 401 and Direct API returning HTTP 404 Invalid Authentication. Obtain the current sanitized flag state and approved provider-account evidence from the authorized staging operator.

`gatewayRouterFactory.js` exposes terminal recovery only when a callable `verifyTerminalFailure` is supplied and the SDK sandbox settlement gate passes. `Backend/src/app.js` supplies no terminal verifier. Direct API admission has separate webhook settlement controls and does not satisfy the existing SDK terminal recovery gate. The recovery route requires `payments.update` when admitted. Successful signed evidence, terminal release, dedicated restoration, general fallback, late success and stock reconciliation passed with local synthetic evidence and an injected finality verifier. Production use and real staging sandbox behavior require separate verification.

Before staging card admission, implement or configure a reviewed authenticated provider lookup bound to merchant, environment, attempt reference, amount, currency and terminal status. Verify that the selected transport can establish irreversible finality. Keep the old hold on provider outages, pending status, mismatched identity or ambiguous evidence. Browser return, timeout and unsigned fields remain status hints only. Confirm the distinct sandbox credential set and keep `PAYABLE_LIVE_ENABLED=false`, email suppression on, and live/provider refund operations unavailable. Redeem no real payment credentials during this phase.

## Release procedure after approval

Run the commands below only after the runner and scoped admission changes pass review, the staging operator confirms identity and hosted MariaDB rehearsal, and deployment receives explicit approval.

### Prepare the release and verify the deployed version

Prepare a dedicated release commit from the approved explicit file inventory. In the source workspace, review untracked files and use selective staging only after commit approval. Keep the current working tree intact. In a clean private staging release checkout, verify the approved commit and exact candidate filenames and checksum artifact. Record the complete SHA and backend/frontend artifact hashes in a private deployment receipt.

```sh
git status --short
git diff --check
git diff --cached --check
git diff --cached --name-status
git rev-parse HEAD
git show --stat "$approved_release_sha"
git diff --name-status "$deployed_sha" "$approved_release_sha"
```

Determine `deployed_sha` from the previous staging receipt, or from a real deployed clone with `git -C "$deployed_checkout" rev-parse HEAD` and `git -C "$deployed_checkout" status --porcelain`. The documented backend uses a file copy, so verify its immutable file hashes against the trusted receipt if it has no Git metadata. Do the same for both deployed frontend artifacts. An unknown version or unexpected deployed drift blocks release.

### Backup and rehearse

With staging Passenger, cron, imports and admin writers quiesced through cPanel, verify the staging DB name and account with a privately provisioned staging-only client options file. Use a restricted backup directory outside all document roots. The backup operator must verify restore capability, including trigger/routine/event privileges if present. Coordinate the database, code, private upload roots and frontend shells as one recovery point.

```sh
set -eu
umask 077
backend=/home/southwes/southwest-staging-backend
storage=/home/southwes/southwest-staging-storage
customer_root=/home/southwes/public_html/southwest-staging-customer
admin_root=/home/southwes/public_html/southwest-staging-admin
api_root=/home/southwes/public_html/southwest-staging-api
backup_dir=$(mktemp -d /home/southwes/private-backups/combo-staging.XXXXXXXX)
mariadb --defaults-extra-file="$staging_client_options" southwes_staging \
  -e 'SELECT DATABASE(), CURRENT_USER(), @@port; SELECT COUNT(*) FROM SequelizeMeta;'
mariadb-dump --defaults-extra-file="$staging_client_options" --single-transaction \
  --routines --events --triggers --hex-blob southwes_staging > "$backup_dir/staging.sql"
tar -C /home/southwes -czf "$backup_dir/backend-and-storage.tar.gz" \
  southwest-staging-backend southwest-staging-storage
tar -C /home/southwes/public_html -czf "$backup_dir/staging-web.tar.gz" \
  southwest-staging-customer southwest-staging-admin southwest-staging-api
(cd "$backup_dir" && sha256sum staging.sql backend-and-storage.tar.gz staging-web.tar.gz > SHA256SUMS && sha256sum -c SHA256SUMS)
```

Keep the archives private because the backend archive can contain environment secrets. Rehearse restore and the ten migrations on an isolated disposable copy matching hosted MariaDB. Use the staging runner only against its approved staging identity, never against a disposable or production DB. Use a separate restore rehearsal harness to run the same exact files and verify equivalent schema, ordinary data and permissions.

### Build, migrate and publish

Use the cPanel Node 26.15.0 activation environment for the staging app. Stage the backend artifact at a verified private release checkout and keep the API routing, HTTPS, authentication boundaries and staging environment configuration in place.

```sh
npm26=/opt/alt/alt-nodejs26/root/usr/bin/npm
(cd "$release_dir/Backend/src/migrations" && sha256sum -c "$approved_combo_checksums")
"$npm26" --prefix "$release_dir/Frontend/Customer" ci --include=dev --include=optional
"$npm26" --prefix "$release_dir/Frontend/Customer" run build:staging
"$npm26" --prefix "$release_dir/Frontend/Admin" ci --include=dev --include=optional
"$npm26" --prefix "$release_dir/Frontend/Admin" run build:staging
rsync -an --exclude='/.env*' --exclude='/.git*' --exclude='/node_modules/' --exclude='/tmp/' \
  "$release_dir/Backend/" "$backend/"
# After reviewing the dry run and verifying the approved stage paths.
rsync -a --exclude='/.env*' --exclude='/.git*' --exclude='/node_modules/' --exclude='/tmp/' \
  "$release_dir/Backend/" "$backend/"
cd "$backend"
node --version
npm --version
npm ci --omit=dev --include=optional
node scripts/staging-migrate.js --inspect
# Require 169 applied and the exact approved suffix, including any separately approved admission migration.
node scripts/staging-migrate.js --apply-staging
node scripts/staging-migrate.js --inspect
# Require the approved total and zero pending.
for pair in Customer Admin; do
  case "$pair" in Customer) target=$customer_root ;; Admin) target=$admin_root ;; esac
  rsync -a --exclude='/index.html' --exclude='/.htaccess' --exclude='/.well-known/' \
    "$release_dir/Frontend/$pair/dist-staging/" "$target/"
  install -m 0644 "$release_dir/Frontend/$pair/dist-staging/index.html" "$target/index.html.release"
  mv "$target/index.html.release" "$target/index.html"
done
```

The commands build the default COD-only staging customer artifact. A later approved card cohort requires a reviewed customer build setting, currently `SW_STAGING_SDK=true` for the staging payment availability UI, and verified backend capability for the chosen sandbox transport.

Use cPanel **Setup Node.js App → Restart** for the verified staging backend. Keep other writers off until the health check passes. Confirm the API responds on the staging host, both sites require Directory Privacy, relevant checkout API responses expose only the intended cohort capabilities, draft media is private, live payments and external mail are off, and robots and HTTP noindex protections remain active. Preserve the staging server configuration and avoid mirror deletion.

### Sandbox acceptance checklist

1. As a staging-authorized admin, create a draft, configure permitted variants and additions, set packaging weight, add private media and allocate existing stock. Check physical, reserved and dedicated starting balances. Confirm an unauthorized user cannot allocate or publish.
2. Publish to the cohort, verify discovery and catalogue configuration, and complete guest COD through the normal checkout. Reconcile mixed-cart pricing, delivery and invoice totals. Verify ordinary guest and registered purchases still work.
3. Only after authenticated sandbox recovery is ready, complete sandbox card checkout with synthetic data. Verify the pending reservation, exact configured amount, conversion to reserved stock and single fulfilment location. Verify signed success, one invoice/outbox record, one deduction and consistent order status.
4. Repeat with independently authenticated terminal failure. Verify eligible dedicated restoration. Use a controlled inactive offer to verify general release and an ineligible stock location to verify retention and reconciliation. Verify unsigned browser return cannot release stock.
5. Replay signed notifications, exercise late success after release, and check that paid orders are never downgraded or deducted twice. Reconcile the original allocation, physical movements, reserved and general balances, and audit records. Verify mixed ordinary and combo operations and no external email or live requests.
6. Keep customer cancellation, individual returns, manual refunds and unsupported restocking blocked. Preserve redacted evidence and close the cohort if any test fails.

### Rollback

Close combo admission and quiesce writers. Preserve pending orders and keep compatible verified settlement available for in-flight payments until reconciled. Restore the previous backend and frontend artifacts with the recorded receipt. Restart only the verified staging Passenger app. For partial DDL or a ledger failure, retain the one-use marker and collect schema and ledger evidence. A reviewed recovery may restore the matching staging-only backup and private storage after preserving post-backup activity and reconciling provider evidence. Historical migration edits, automatic ledger surgery and dropping populated order or recovery history are outside the rollback procedure.

## Regression results

| Run | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Full backend, including checkout and inventory commands | 1,667 | 5 | 26 |
| Disposable MySQL Combo Offers and Chrome | 35 | 0 | 0 |
| Disposable gateway, PAYable and reservation regression | 200 | 0 | 0 |
| Customer frontend | 227 | 0 | 17 |
| Admin frontend | 39 | 0 | 4 |

The full-run failures match the approved Phase 11B baseline. Three need the socket harness and passed there. The Colombo date-window failure reproduced on clean HEAD in Phase 11A. The protected runner still rejects the unapproved migration aggregate. The ten-entry replay and byte-by-byte verification established the candidate inventory without changing the protected runner.

Both production builds passed using the isolated local build procedure. Both staging builds passed the isolation verifier, including API origin and crawler controls. The customer staging verifier had rejected a production API string in the emitted gateway code on both clean HEAD and the active checkout. Phase 11C changed the customer gateway initialization to call the production helper only in production mode, allowing the staging bundle to omit that reference. The production gateway checks and verifier retain their existing rules. The customer tests and production build passed again with this change.

`git diff --check` and the protected manifest proposal's apply preflight passed. Phase 11C changed one frontend line group for build isolation and added this report. Log and proposal artifacts were generated outside the working tree. There was no staging deployment, live payment enablement, credentials change, development database reset, commit or push. Phase 10 remains postponed.

## Pending staging manifest addendum after local Admin grant approval

The separately approved local migration adds entry 11 after the ten files listed above.

| Order | Filename | File SHA-256 |
| ---: | --- | --- |
| 11 | `20261217171000-grant-admin-combo-draft-permissions.js` | `c65cd7dcc7ab799b1c9f29f74175fbf76790df2d54952be00e1ba7d249eacb93` |

The revised pending proposal contains 180 files with aggregate SHA-256 `4ee523a747d6d04d7872598cd09178cbdb64f7dbef1cc8b04a1d80207f1369b3`. The existing protected 169-file digest still matches. For this proposal, the reviewed runner must require the complete 169-entry historical ledger and the exact eleven-entry pending suffix. It must also verify the three Admin draft grants after apply. Local approval does not authorize a protected staging manifest change or deployment.
