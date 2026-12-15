# South West PAYable integration handover

Date: 11 December 2026 (Asia/Colombo)

## Result

RESULT: SOUTH_WEST_READY_FOR_SANDBOX_ACCEPTANCE

The repository contains the isolated sandbox payment implementation, payment attempt provenance, settlement safeguards, bounded administrator recovery, and a reviewed-but-not-run activation procedure. Public PAYable activation remains disabled. Cash on Delivery (COD) checkout and fulfillment regressions pass. Read this result as readiness for an explicitly approved sandbox acceptance session; provider authentication and the business-database migration have not been exercised in this session.

## Existing architecture audit

- `Payment` belongs to `Order`; `Order` owns its payments, invoices, addresses, order items, deliveries and promotion records. `GatewayPaymentAttempt` relates to its internal payment and order and has provider/environment scoped identifiers.
- Registered and guest checkout already create online orders, payments and invoice records and handle stock/promotion effects. These checkout controllers were not changed as part of recovery work.
- Order status transitions and cancellation have existing inventory and promotion lifecycle behavior. Delivery updates have a gateway financial guard; a paid gateway order remains pending until a separate delivery action. Payment reports use LKR collection state and existing payment rows.
- Invoice finalization and gateway invoice settlement are separate. Gateway payment settlement updates invoice history and the outbox atomically, while keeping the order in its existing pending state.
- Admin authorization uses `payments.view` for reads and `payments.update` for evidence recovery. The existing audit log redacts credentials and card-related values; a dedicated recovery audit table records every bounded retry and result.
- SMTP delivery is centralized in `emailService.sendEmail`. Sandbox suppression throws before transport creation; callers/outbox therefore do not record a successful delivery. The notification outbox has no registered production scheduler/transport.

No checkout, cancellation, stock restoration, promotion restoration, invoice-finalization, fulfillment, reporting or SEO implementation was changed for this handover.

## Implementation added or completed

- Added database connection identity verification requiring the approved local development/sandbox flags and a matching live MySQL identity query.
- Added payment-attempt provenance. New sessions record `payable_sdk_sandbox` or `synthetic_test`; historical attempts default to `legacy_unknown`. A test-only status-1 settlement mode is available solely under `NODE_ENV=test` with `PAYABLE_TEST_ACTUAL_SETTLEMENT=true` and a verified disposable socket-only MySQL identity. It cannot pass the local-business-database identity check.
- Added gated settlement after durable webhook evidence ingestion. The settlement service rechecks signature, evidence digest, SDK provenance, merchant, invoice, amount, currency, payment associations and unique provider references. Unknown or conflicting outcomes remain in reconciliation. Replays are safe, invoice/outbox writes remain atomic, and payment settlement does not fulfill an order.
- Added an authenticated recovery endpoint for existing payment evidence. It requires `payments.view` and `payments.update`, the settlement gate and database identity check; takes only a 64-character evidence digest; refuses settled or conflicting evidence; limits recovery to three attempts per digest per 15 minutes; reuses settlement; and records its result. It cannot accept administrator-provided amount/status/reference fields or force a payment to paid.
- Added a recovery audit migration with a provider/environment/evidence foreign key, admin and time indexes, processing/result states, and rollback refusal when audit records exist.
- Added a permission-gated recovery control to the existing reconciliation UI, with a confirmation dialog and processing, success, reconciliation and failure states.
- Added the isolated MySQL harness and an activation script that was syntax-checked only. The activation script verifies branch, callback origin and URL paths, applies sandbox-only flags within its own process (without editing `.env`), checks credential presence without printing values, verifies live database identity and pending migration names, stops on unrelated pending migrations, requires explicit `APPLY`, and starts no order or provider request automatically. For this no-refund acceptance it scopes the unused refund callback to a deliberately unmapped path on the temporary tunnel; the forwarder rejects that path.
- Added [the manual sandbox acceptance checklist](PAYable_SANDBOX_ACCEPTANCE_CHECKLIST.md), including inventory and promotion side effects of any future test checkout.

## Files created or modified for the payment work

Created:

- `Backend/scripts/activate-payable-sandbox.sh`
- `Backend/src/migrations/20261211130000-create-gateway-recovery-audit.js`
- `Backend/src/tests/gatewayAttemptProvenance.mysql.test.js`
- `Backend/src/tests/gatewayRecoveryAudit.mysql.test.js`
- `Backend/src/tests/gatewayRecoveryAuditMigration.test.js`
- `docs/PAYable_SANDBOX_ACCEPTANCE_CHECKLIST.md`

Modified:

- `Backend/scripts/run-gateway-disposable-mysql.sh`
- `Backend/src/routes/gatewayAdminRoutes.js`
- `Backend/src/services/gatewayAdminService.js`
- `Backend/src/services/gatewaySettlementService.js`
- `Backend/src/tests/emailService.test.js`
- `Backend/src/tests/gatewayAdmin.test.js`
- `Backend/src/tests/gatewayRouterFactory.test.js`
- `Backend/src/tests/gatewaySettlement.mysql.test.js`
- `Frontend/Admin/src/api/gatewayAdminApi.js`
- `Frontend/Admin/src/api/gatewayAdminApi.test.mjs`
- `Frontend/Admin/src/components/common/GatewayPaymentReview.vue`
- `docs/SOUTH_WEST_FINAL_HANDOVER.md`

The current working tree also contains earlier local payment-gateway work and unrelated user changes. In particular, the user-protected files `Backend/src/tests/bulkSpecificationImport.mysql.test.js`, `Backend/tests/productUrlLifecycle.test.js`, `Frontend/Customer/public/sitemap.xml`, `Frontend/Customer/tests/seoAnalytics.test.mjs`, and `docs/Standard_Specifications_Review.xlsx` were preserved and not overwritten.

## Database schema and migration safety

`gateway_payment_recovery_audit` stores only provider, environment, the referenced event digest, admin ID, processing/result status, a constrained reason code, and timestamps. It stores no webhook body, signature, key, token, payment amount or card data. Rate-limit and admin-history indexes are included. Its foreign key points to the existing provider/environment-scoped evidence key.

The additive provenance migration uses `legacy_unknown` for old attempts. Rollback refuses to discard any non-legacy provenance. The recovery-audit migration refuses to drop its table while audit rows exist. Upgrade and rollback checks ran only in randomly named `pg6_test_*` databases on the runner's own temporary data directory and Unix socket, with TCP networking disabled. No migration was run against the existing `south_west` database.

## State and settlement rules

- Synthetic disposable tests may settle only their synthetic success status (`9001`) and synthetic provenance.
- The SDK sandbox path may settle only an attempt with `payable_sdk_sandbox` provenance and the documented success example status `1`, after the original stored webhook signature and all local financial associations are reverified.
- Legacy provenance, mode crossover, unknown status values, conflicting references, duplicate associations and late/conflicting evidence stay in reconciliation.
- Unknown payment outcomes never trigger a new payment request, stock restoration, cancellation or fulfillment.
- Duplicate evidence cannot create a second invoice payment entry or notification outbox row.
- Recovery reruns the existing settlement rules. It cannot alter provider facts or overwrite a financial conflict.

## Verification results

- Disposable MySQL gateway integration suite: **132 passed, 0 failed, 0 skipped**. It covered legacy provenance migration with existing order/payment rows, successful signed status-1 SDK-provenance settlement, rejection of non-disposable database identity, recovery audit upgrade/rollback, full database-backed admin recovery, replay safety, invoice balance/history, outbox, duplicate/conflicting evidence and existing synthetic settlement cases.
- Consolidated gateway, PAYable, payment-availability, COD financial guard, invoice PDF and mocked email suite: **420 passed, 0 failed, 0 skipped**.
- Customer frontend tests: **222 passed, 0 failed, 15 skipped**. Skipped tests require the optional browser/HTTP setup.
- Admin recovery API tests: **13 passed, 0 failed**.
- Admin frontend production build: **passed** into a temporary output directory.
- Customer full production pipeline: **passed** in a temporary copy against a local fixture API with an empty catalog. Client Vite build, SSR information-page rendering (7 pages), sitemap generation and homepage structured-data generation all completed. The original sitemap was not overwritten.
- `bash -n` on the unexecuted activation script, JavaScript syntax checks and `git diff --check`: **passed**.

The MySQL runner first exposed a local MySQL 9.4 initialization crash when run in the restricted process. The same test runner succeeded after approval for its isolated local server process; it only started/stopped the server it created and removed its own `/tmp/sw-pg6-db.*` directory. No existing MySQL service or schema was used.

## PAYable contract evidence and uncertainties

- PAYable's [Direct API authentication documentation](https://dev-developers.payable.lk/docs/ipg-direct-api/authentication) documents `POST /ipg/auth/direct-api`, `base64(businessKey:businessToken)`, `client_credentials`, a web `originDomain`, and a 300-second access token.
- PAYable's [payment webhook documentation](https://dev-developers.payable.lk/docs/ipg-direct-api/webhooks) gives the one-time webhook signature field order and SHA-512 formula, an example with status code `1` and message `SUCCESS`, the common callback fields, and acknowledgement JSON `{ "Status": 200 }`. The docs describe a typical payload; they do not enumerate all possible status codes or prove that `1` is the only successful outcome.
- The npm listing for [payable-ipg-js 4.1.6](https://www.npmjs.com/package/payable-ipg-js?activeTab=versions) links to the SDK source and documents the JavaScript hosted checkout package. PAYable's official docs describe a web return URL and require public HTTPS for server callbacks. The detailed Direct API session response example (`PENDING`, `uid`, `statusIndicator`, `paymentPage`) came from the package-linked public integration guide, not an authoritative PAYable contract page. The SDK response contract and hosted-page URL shape still need confirmation from PAYable for this merchant account.
- Amounts remain exact signed strings (the published sample uses two decimal places, e.g. `100.00`); no numeric rounding/coercion is used in signature verification.
- PAYable authentication previously returned HTTP 404 for the configured account. This session made no provider request. Refund authentication/outcome contract, accepted callback tunnel domain, merchant-specific status mapping and actual sandbox acceptance remain external dependencies.

## Email and business-data safeguards

No email was sent. The mocked email test proves sandbox suppression runs before nodemailer transport creation; the payment outbox cannot treat a thrown suppression as sent. No public payment flag, live flag, webhook activation flag or `.env` file was changed by this session. No business database was accessed, no migration applied, no test order created, no stock/promotion/financial record changed, no actual refund/payment request made, and no deployment or commit occurred.

If an approved manual checkout is later created, existing checkout may decrement/reserve inventory, create order/payment/invoice records, and consume promotion usage. Cancellation or failed/pending payment does not imply that those effects are reversed. Follow the checklist and do not delete records or correct stock/promotions without an expressly approved safe procedure.

## Remaining approvals and next phase

1. Confirm PAYable sandbox authentication, the `paymentPage` contract, status semantics and acceptance of the temporary callback domain with PAYable.
2. Review the displayed migration list and authorize the local `south_west` migration separately. The activation script has not been run and no migration is applied.
3. Run the manual sandbox acceptance checklist with an explicitly approved test checkout. Keep live payments, refunds and real email disabled.
4. Review the resulting evidence before starting the next payment-gateway phase.
