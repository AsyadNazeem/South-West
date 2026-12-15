# PAYable payment lifecycle fix report

## Findings

- With `PAYABLE_SANDBOX_SETTLEMENT_ENABLED=false`, the webhook stores verified evidence but skips financial settlement. This explains how a successful provider payment can remain unpaid in the application. The hosted configuration and evidence for the reported order were outside this local review.
- The SDK documents status 1 as success and status 2 as failure. It gives no guarantee that a signed status 2 can never be followed by success. Dismissal, timeout and browser redirects cannot establish a terminal outcome. [PAYable notification fields](https://github.com/payable/ipg-js#listening-to-payment-notification-data)
- The staging migration runner was pinned to the original 163-file manifest and could not inspect the reservation release. The latest version verifies the 164-file manifest and accepts the complete prior release as the baseline for the reservation migration.
- The admin order list called guest orders walk-ins. It now uses the order snapshot and customer type. The customer order history gives the payment method, badge and status link room to wrap independently.

## Payment and inventory

Registered sessions use ownership checks. Guest lookups require the guest checkout or scoped recovery credential. Both checkout flows validate the card billing snapshot before creating the order. Card checkout reserves stock and COD follows its existing path. The result page reads authenticated backend status. Reopening the page does not settle or initiate a new payment.

Authorized signed success verifies evidence, amount, currency, reference and SDK provenance. A single database transaction consumes the reservation, deducts physical stock, creates sale movements, updates the invoice and payment, records a durable outbox entry, and marks evidence settled. The order payment status becomes paid and its operational status can remain pending for approval. Duplicate and concurrent success processing converge on the committed outcome. Notification delivery remains disabled.

Uninitiated card orders can release stock through the existing guarded cancellation workflow. Initiated orders require matching signed status-2 evidence and independent terminal confirmation. The recovery service locks order, payment, attempt, evidence, invoice and stock, then releases the reserved quantity in the same transaction that marks the attempt and payment failed and writes the audit record. Physical stock, order operational state, and invoice balances stay intact. Only a matched completed audit enables idempotent replay. Existing signed success blocks release. Later success enters reconciliation and leaves physical stock and the invoice untouched.

### Recovery adapter and operator access

The recovery-only endpoint is `POST /api/gateway-admin/payment-evidence/:digest/release-terminal-failure`. It requires authentication and both `payments.view` and `payments.update`. The authenticated actor and evidence digest are the only inputs accepted from the request. The trusted server adapter receives the digest and must return that digest, `outcome: irreversible_failure` and a stable opaque confirmation reference. It must independently authenticate the finality record, correlate the exact merchant sandbox transaction and amount to the signed evidence, and reject ambiguous, inconsistent, stale or unavailable results. A client-submitted reference, signed status 2 on its own, an unsigned timeout, abandonment, or a browser return supplies no terminal authority. The recovery audit retains the actor, exact signed-evidence digest, timestamp and SHA-256 hash of the independent confirmation reference. Preserve the corresponding provider record under access control.

No finality adapter is registered in the application. Before activation PAYable must supply a supported authenticated final-status source or controlled independently authenticated reconciliation evidence, define what proves irreversibility and how later success or contradictory provider references are handled, and supply sandbox cases for failure and late-success handling. Register a reviewed adapter only after those conditions are met. The staging router then exposes only the recovery write route under the existing sandbox settlement gate. A previously stored signed success remains eligible for authorized provider redelivery or the existing audited success recovery in supported contexts.

### Inventory mutation paths

Card checkout coordinates with location deactivation and reclassification by locking eligible locations before stock allocation. Stock edits cannot reduce reserve below active order reservations or deactivate stock while those reservations exist. Deletion preserves FK-protected history. Manual stock removals, including transfer-out, compare the exact thousandth-unit result against the locked reserve floor. Stock counts reject a balance below reserved units. Receipts, transfer-in, and opening-stock imports add stock without clearing reservations.

## Local verification

- `bash Backend/scripts/run-gateway-disposable-mysql.sh` passed 137 tests with zero failures and zero skips. It exercises transactional success, signed failure without finality, audited finality, fractional stock protection, concurrent release, stored success racing release, late success and rollback after injected audit failure. It checks its private socket, data directory and networking-disabled setting.
- The broader backend run finished with 1,157 passed, zero failed and five SQL-fixture skips across 1,162 tests. The focused staging, gateway, checkout and inventory Node suite passed 805 tests with zero failures and zero skips. These suites overlap. It includes the HTTP authorization tests and migration-ledger fixtures. Hosted MariaDB migration execution remains unverified.
- Both Vite staging verifiers passed. Customer Node tests passed 302 of 318 with 16 fixture-dependent skips and zero failures. The separate compiled staging SDK Chrome test passed 1 of 1. Admin Node tests passed all 35. Mobile and genuine hosted PAYable acceptance remain open. Gitleaks reported zero findings across the payment release files and both staging builds. JavaScript and shell syntax checks and git diff --check passed.

## Manual staging sequence

1. Restore Directory Privacy or equivalent reviewed access controls before testing. Staging contains copied production data and the customer site's Directory Privacy was removed during SDK testing. Restrict tester access and use synthetic fixtures. Keep the webhook route reachable for approved signed provider traffic under separately reviewed rules.
2. Review the release diff and store a private coordinated backup of staging database, storage, backend, built sites and cPanel configuration. Stop staging writers during migration inspection. Work from `/home/southwes/southwest-staging-repo` and use the existing backend path `/home/southwes/southwest-staging-backend`. Confirm `DATABASE()`, `CURRENT_USER()` and `@@port` match `southwes_staging`, `southwes_stgapp@localhost` and `3306`. Preserve the app's current pool limits and reconcile capacity with the staging account. The migration runner uses a pool of one.
3. Install the reviewed backend with the existing staging runtime. Run `node scripts/staging-migrate.js --inspect` from the backend. Expect 164 applied and zero pending if the manually recorded migration is present. If 163 are applied and the reservation migration is the only pending entry, verify the table and start marker are absent before an authorized `--apply-staging`. Compare the actual table, indexes, foreign keys, check and column definitions with the migration on either path. Stop if table, marker and ledger disagree. MySQL DDL may survive a failed ledger insert. Preserve evidence and use a reviewed restore or repair.
4. Keep email suppression enabled and all outbound workers disabled. In the reviewed sandbox window only, set `PAYABLE_SANDBOX_SETTLEMENT_ENABLED=true` using the existing staging authorization settings and restart Passenger. Check API health and card availability. Leave live payments and admin gateway actions disabled.
5. Build with `SW_STAGING_SDK=true npm --prefix Frontend/Customer run build:staging` and `npm --prefix Frontend/Admin run build:staging`. Publish the verified assets then the HTML shells into `/home/southwes/public_html/southwest-staging-customer` and `/home/southwes/public_html/southwest-staging-admin`. Preserve the separate `/home/southwes/public_html/southwest-staging-api` root and existing .htaccess protections.
6. Check registered and guest COD and sandbox card on desktop and mobile. Check ownership isolation, guest recovery, refresh and duplicate-click behavior, signed webhook delivery, one payment and stock deduction, invoice balance, one outbox record and no delivered notices. Exercise decline and abandonment, confirm held stock and support reconciliation, and capture sanitized provider identifiers. Local test results do not establish genuine PAYable card authorization or hosted callback delivery.

## Rollback

Stop card checkout and staging writers. Preserve pending attempts and evidence for reconciliation. Disable sandbox settlement and roll back backend and both frontend releases together. Restore protected configuration, restart Passenger and verify COD and API health. Preserve reservation history and avoid dropping migration tables. Use the coordinated database and storage backup only after reviewing intervening orders, payments and late provider notifications.

## Independent release-readiness audit against e72047d

| Severity | Finding | Resolution or release condition |
|---|---|---|
| Critical | No confirmed Critical local defect in the reviewed payment diff. | Keep production and live payments outside this release. |
| High | Migration 164 could appear applied while the reservation table was missing or had an incompatible engine. A pending 164 could create an interruption marker before discovering incompatible foreign-key parents. | The migration runner now checks for a real InnoDB reservation table when 164 is recorded and checks the InnoDB unsigned BIGINT parent keys before attempting DDL. Both paths have regression tests. Hosted column, constraint and index comparison remains required. |
| High | Hosted staging privacy and schema are unverified. Prior reports describe copied production data and customer Directory Privacy being removed. | Require private or sanitized staging with a reviewed server callback exception, verified database identity, a matching reservation schema and private backups before enabling checkout. |
| High | PAYable's public description of signed status 2 supplies no irreversible finality guarantee. | Keep the recovery endpoint disabled. An authenticated finality source, defined late-success semantics, a reviewed adapter and sandbox evidence are required before enabling it. These are independent of the successful-payment acceptance window. |
| Medium | Signed success received while settlement is disabled remains stored. Older card orders lacking reservations may also be held for reconciliation. | Start acceptance with a new synthetic order after enabling the authorized settlement gate. Keep older evidence and reservations intact. Resolve any earlier success through verified redelivery or supported authorized recovery. |
| Medium | Conflicting notifications can leave the status in review even where a prior verified payment has settled. Overlapping transactions can deadlock and settlement retries once before journaling. | Retain conflict evidence and review the payment, invoice and inventory together. Disposable tests cover replay, concurrent success and release, and late success. Monitor these outcomes during hosted acceptance. |
| Medium | MySQL fixtures verify application transitions but cannot establish deployed MariaDB behaviour, actual PAYable delivery, or every inventory endpoint's concurrent behaviour. | Rehearse on the deployed MariaDB version where possible. Check stock counts, transfers, receipts and overrides with fresh reservations during acceptance. |
| Low | The broad backend run exposed a stale simulated guest checkout fixture. The fixture omitted mandatory billing details and lacked a reservation persistence mock. | Corrected the synthetic address and verified both reservation writes and unchanged physical stock. |
| Low | Some browser tests require optional fixtures. | The separately enabled Chrome staging SDK fixture verifies compiled checkout and forged return handling. Mobile and hosted browser support remain acceptance items. |

The webhook parser preserves signed wire values and rejects duplicate keys. Ingestion verifies the signature before writing allowlisted evidence. Settlement verifies signature and digest again and matches the order, invoice, payment, references and amount before updating state. Staging write transactions verify their actual database identity. The success path commits payment, order financial status, invoice, stock, movement, outbox and evidence together. Browser redirects supply no financial authority. Registered ownership, guest token binding and scoped recovery still guard payment reads. The admin manual payment endpoint rejects provider payment confirmation. COD retains its independent checkout and delivery settlement path.

**Staging verdict.** The local implementation is suitable for a controlled successful-payment acceptance test with terminal recovery disabled, once the staging-only prerequisites above pass. Keep email suppression enabled, use fresh synthetic records, and restrict the acceptance window to sandbox credentials and signed status-1 success. Actual staging deployment, callback reachability and provider acceptance are unverified.

**Production verdict.** No production release approval. This audit establishes sandbox behaviour with local fixtures. Production provider authorization, live operational controls, recovery and reconciliation readiness, and genuine hosted acceptance remain separate release gates.

### Recommended commit contents

- `Backend/scripts/run-gateway-disposable-mysql.sh`
- `Backend/scripts/staging-migrate.js`
- `Backend/src/controllers/customerCheckoutController.js`
- `Backend/src/controllers/guestCheckoutController.js`
- `Backend/src/controllers/inventoryLocationController.js`
- `Backend/src/controllers/inventoryStockController.js`
- `Backend/src/controllers/inventoryStockMovementController.js`
- `Backend/src/routes/gatewayAdminRoutes.js`
- `Backend/src/services/gatewayAdminService.js`
- `Backend/src/services/gatewayApplicationService.js`
- `Backend/src/services/gatewayRouterFactory.js`
- `Backend/src/services/gatewaySettlementService.js`
- `Backend/src/services/gatewayStockReservationService.js`
- `Backend/src/tests/gatewayAdmin.test.js`
- `Backend/src/tests/gatewaySettlement.mysql.test.js`
- `Backend/src/tests/stagingMigrationRunner.test.js`
- `Backend/src/tests/variantCartReview.test.js`
- `Frontend/Admin/src/pages/sales/OrderDetails.vue`
- `Frontend/Admin/src/pages/sales/Orders.vue`
- `Frontend/Customer/src/pages/account/MyOrders.vue`
- `Frontend/Customer/src/services/gatewayPayment.js`
- `Frontend/Customer/src/services/gatewayPayment.test.mjs`
- `docs/PAYABLE_PAYMENT_LIFECYCLE_FIX_REPORT.md`

### Keep excluded

- `Frontend/Customer/public/sitemap.xml`
- `docs/PAYable_SANDBOX_ACCEPTANCE_CHECKLIST.md`
- `docs/SOUTH_WEST_FINAL_HANDOVER.md`
- `docs/Standard_Specifications_Review.xlsx`
- Local configuration, credentials, generated staging builds and test artifacts.

## Customer experience follow-up

The regular local applications use the ignored local profile. The merchant values in the base backend configuration were left unused and the sandbox credential and callback fields in the local override stay empty. The hosted card entry screen remains unverified. The current browser availability gate controls checkout and the configured card price on product details. No card data is collected by these paths.

Dashboard counts, recent order totals, online sales summaries and product, category, brand and variant sales reports exclude unsettled card orders. Paid card orders count even while operational approval is pending. COD reporting retains its existing behaviour. My Orders labels outstanding card payments as awaiting payment and lets a customer reopen payment status after a terminal failure.

Retry remains disabled for an initiated order. A signed provider failure, expiry or browser abandonment alone cannot authorize another charge or release stock. The existing audited terminal recovery requires an independently authenticated finality adapter. Before implementing sequential retries, establish that finality contract and a reviewable late-success procedure. Each later attempt must have a unique merchant reference, preserve old evidence, reprice and reserve under locks, and serialize settlement for the order. The existing single-attempt checks remain in place.

Once approved sandbox values are available, follow the [local configuration guide](PAYABLE_LOCAL_DEVELOPMENT.md). If PAYable does not approve the local return or webhook arrangement, use the protected staging steps above with a dedicated sandbox merchant, synthetic orders, a reviewed public signed-webhook route and email suppression. Verify the hosted sandbox screen and stop before submitting any payment unless separate authorization has been given. No changes from this follow-up were deployed.

## Phase 2 outcome handling

The [local lifecycle guide](PAYABLE_LOCAL_DEVELOPMENT.md#phase-2-payment-outcomes) records the current outcome and transition matrix. The status API and admin order details read the same financial outcome rules. Signed success seen before settlement appears as pending verification. A matching recovery audit is required before reporting definitive failure. Existing paid records retain their confirmed status when contradictory observations arrive, and material conflicts remain visible for administrative reconciliation.

The payment result page shows receipt details only from a corroborated backend settlement. Registered customers can open their own order and see its card invoice balance. Guest recovery remains read-only and scoped to the original order. The unresolved genuine sandbox order 36 and its reservation remain outside the simulation. PAYable approval and genuine signed webhook verification on isolated staging are still pending.

## Phase 5 Continue Checkout and retry

The [local development guide](PAYABLE_LOCAL_DEVELOPMENT.md#phase-5-continue-checkout) records the backend eligibility matrix and authorization model. The original order, payment, draft invoice and intact online reservation can be reused for first dispatch. Eligibility is checked again inside the dispatch transaction. Concurrent requests are serialized and app-visible payment histories retain the original attempt. Guest recovery links remain read-only.

Local first dispatch and the Phases 1 through 4 regression suites passed. Phase 5 remains partial. Hosted reopening and terminal replacement are provider-blocked for genuine attempts. Synthetic replacement and stock reacquisition were not implemented. The current reconciliation path preserves successful evidence following an audited terminal release without settling an order against released stock. The new path has no migration. No genuine provider session, database change outside the disposable suite or deployment was performed. Order 36, payment 20, invoice 20, attempt 7 and reservation 2 stayed out of testing.

## Phase 6 paid invoice delivery

The [Phase 6 development guide](PAYABLE_LOCAL_DEVELOPMENT.md#phase-6-payment-notifications) contains the outcome matrix, recipient rules, worker configuration and staging checklist. Existing settlement inserts one paid-invoice event atomically with inventory, order and invoice updates. The worker now distinguishes known rejection from uncertain acceptance, uses bounded backoff and exposes sanitized delivery status on the authorized admin order view. Registered snapshots must still match the active verified account address. Guest snapshots come from authorized checkout. Existing in-app terminal status and reconciliation remain the customer and operator paths for non-paid outcomes.

The additive outbox migration preserves existing events and adds last-attempt time, failure category and transport acceptance reference. Its staging inspector verifies the metadata when recorded in the ledger. External transport and supervision still require a separately reviewed delivery contract. Neither ordinary SMTP nor a public capture or resend endpoint is connected to the gateway outbox.

## Phase 7 gateway operations

The [admin gateway guide](PAYABLE_LOCAL_DEVELOPMENT.md#phase-7-admin-payment-gateway) records the permission matrix, metric formulas, review workflow and rollout requirements. Phase 7 adds a dedicated bounded operations view for sandbox card checkout, backed by the existing financial, stock, evidence, notification and audit tables. Structured operational decisions are written to the existing audit log. The financial reconciliation record remains outstanding independently of operational review. No Phase 7 migration, provider inquiry, financial override, refund dispatch or resend action was added.
