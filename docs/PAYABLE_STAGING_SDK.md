# PAYable SDK on existing South West staging

Deploy only after the dependency and SDK changes have passed release review. Use the existing staging sites, database, media and private Passenger configuration. The base paths, environment, backup and static publishing procedures are in [Permanent staging](PERMANENT_STAGING.md). Keep the previous backend and both published SPAs available together.

## Prepare and verify

1. Record the approved commit and the currently installed backend and frontend releases. Back up the protected cPanel environment, document-root configuration, current assets, staging database and storage to private storage. Verify the restore point. Stop staging writers while taking the coordinated database snapshot.
2. In the existing staging application environment confirm the following. Enter the staging password only at the prompt. Expect exactly `southwes_staging`, `southwes_stgapp@localhost` and `3306`. Stop on a mismatch. For the payment lifecycle branch, review the migration inspector's 155 baseline entries and thirteen authorized gateway migrations, including order stock reservations, paid-invoice delivery metadata, the refund request workflow, manual notification retry history, and Direct API attempt provenance. Confirm zero pending before enabling sandbox checkout. Rehearse approved pending migrations on a disposable copy with the same MariaDB version before applying them in a separately authorized staging window.

```sh
mysql --protocol=TCP --host=localhost --port=3306 --user=southwes_stgapp -p southwes_staging \
  -e 'SELECT DATABASE(), CURRENT_USER(), @@port'
cd /home/southwes/southwest-staging-backend
node scripts/staging-migrate.js --inspect
```

3. Install the approved Backend files into the private staging Passenger application using the existing release procedure. Use its Node environment and `npm ci --omit=dev --include=optional`. Preserve the existing storage mounts and private settings. Set these overrides only in the staging cPanel app. Supply both merchant values privately from the sandbox account. Use the existing independent staging authentication secrets.

```dotenv
APP_ENV=staging
NODE_ENV=production
DB_NAME=southwes_staging
DB_USER=southwes_stgapp
DB_HOST=localhost
DB_PORT=3306
CUSTOMER_APP_URL=https://staging.southwest.lk
PUBLIC_API_URL=https://api-staging.southwest.lk
PAYABLE_STAGING_SDK_ENABLED=true
PAYABLE_ENABLED=true
PAYABLE_APPLICATION_ENABLED=true
PAYABLE_SDK_ENABLED=true
PAYABLE_SANDBOX_CHECKOUT_ENABLED=true
PAYABLE_SANDBOX_SETTLEMENT_ENABLED=false
PAYABLE_ENVIRONMENT=sandbox
PAYABLE_BASE_URL=https://sandboxipgpayment.payable.lk
PAYABLE_CURRENCY=LKR
PAYABLE_ORIGIN_DOMAIN=https://staging.southwest.lk
PAYABLE_SANDBOX_CALLBACK_ORIGIN=https://staging.southwest.lk
PAYABLE_RETURN_URL=https://staging.southwest.lk/payment-result
PAYABLE_LOGO_URL=https://staging.southwest.lk/SWLogo.png
PAYABLE_WEBHOOK_URL=https://api-staging.southwest.lk/api/gateway/webhooks/payment
PAYABLE_MERCHANT_KEY=<staging-sandbox-merchant-key>
PAYABLE_MERCHANT_TOKEN=<staging-sandbox-merchant-token>
PAYABLE_LIVE_ENABLED=false
PAYABLE_ADMIN_ENABLED=false
PAYABLE_TEST_ACTUAL_SETTLEMENT=false
LOCAL_CARD_PREVIEW=false
SANDBOX_DISABLE_EMAILS=true
WARRANTY_VIDEO_ENABLED=false
MERCHANT_SYNC_ENABLED=false
REVIEW_EMAIL_ENABLED=false
REVIEW_EMAIL_WORKER_ENABLED=false
```

Leave the cancellation URL unset or equal to the return URL. Leave Business credentials, refund URL, outbound mail, Google OAuth and remote worker credentials unset. Keep workers and cron disabled. Preserve the base runbook's allowed origins, independent auth secrets and staging file paths.

4. Restart staging Passenger and inspect the sanitized startup result. Check the API root and availability with read-only requests.

```sh
curl --fail --silent --show-error https://api-staging.southwest.lk/
curl --fail --silent --show-error https://api-staging.southwest.lk/api/gateway/availability
```

Expect HTTP 200 and `{"card":true}` from availability. It reports permission to start an SDK session even when settlement is held. Use sandbox settlement only in a separately authorized acceptance window. Set `PAYABLE_SANDBOX_SETTLEMENT_ENABLED=true` and restart before starting a fresh acceptance order. Keep the test settlement flag false.

5. In a private checkout at the same approved SHA with the staging Node environment, set `release_dir` to the absolute checkout root. Build and verify both SPAs.

```sh
npm26=/opt/alt/alt-nodejs26/root/usr/bin/npm
"$npm26" --prefix "$release_dir/Frontend/Customer" ci --include=dev --include=optional
SW_STAGING_SDK=true "$npm26" --prefix "$release_dir/Frontend/Customer" run build:staging
"$npm26" --prefix "$release_dir/Frontend/Admin" ci --include=dev --include=optional
"$npm26" --prefix "$release_dir/Frontend/Admin" run build:staging
```

Publish each verified `dist-staging` into its own staging document root, assets first and shell last. Preserve .htaccess, Directory Privacy and noindex headers. Check deep links, robots exclusion, staging API and uploads, and browser network traffic. Customer uses top-level navigation to the sandbox hosted page. Preserve the existing CSP.

## Hosted acceptance record

- Use synthetic registered and guest identities, staging inventory and provider-approved sandbox test details. Verify COD totals, order history, stock reservation and admin visibility for each. Confirm admin payment and refund dispatch controls stay disabled. Check the application mail-suppression log, outbound queues and worker state. Confirm provider receipt settings with the sandbox operator before submitting any checkout details.
- Verify the customer sees card only with both the customer build opt-in and backend authorization. Confirm customer ownership and guest recovery survive a return. A refresh, double click or repeated session request must produce one reservation and at most one provider dispatch. Record only sanitized attempt and order references.
- Confirm PAYable enables the staging merchant domain and sandbox features. Verify the sandbox can access the logo and public API webhook, and a returning tester can pass customer Directory Privacy. Keep passwords, signed payloads, tokens, personal details and card data out of the acceptance record.
- After authorized sandbox checkout, capture the provider outcome, timestamp and matching redacted reference. A browser return, even with a success parameter, leaves the UI pending until the API confirms settlement. Verify receipt of a signed notification, its integrity, SDK provenance, matching invoice, reference, amount and LKR currency. Inspect the app's payment, order, invoice and evidence in staging. A verified success should settle once, atomically. Confirm a duplicate provider delivery causes no second payment, invoice update, stock change or notification.
- Follow a declined, abandoned or conflicting attempt through recovery. A pending or review result must permit support reconciliation without automatic redispatch. Signed success uses statusCode 1. Signed failure (2) supplies no authority to mark paid. Resolve unexpected provider values or mismatches with PAYable using sanitized records. [Provider notification fields](https://github.com/payable/ipg-js#listening-to-payment-notification-data)
- The prior reported HTTP 200 established session creation only. Card authorization, Directory Privacy behavior across the return, genuine callback delivery, real provider idempotency and hosted settlement still need this acceptance. Refund dispatch stays disabled. Local validation used mock HTTPS and disposable MySQL.

## Roll back

Stop new payment attempts and staging writers. Record and reconcile outstanding sandbox sessions and late callbacks with the operator before reopening checkout. Restore the prior cPanel environment with all payment enablement flags false and remove the merchant credentials. Restore the previous backend and both SPA releases with their protected site configuration, then restart staging Passenger. Verify API health, card unavailability, COD checkout, worker suppression and order consistency. Preserve the reservation and payment ledger when rolling back application code. Restore the matching database and storage backup only under an approved recovery plan after preserving intervening orders and evidence.

## Changed files

- `Backend/src/config/payableConfig.js`
- `Backend/src/config/payableSandboxDatabaseIdentity.js`
- `Backend/src/config/payableSandboxGate.js`
- `Backend/src/config/payableStagingSdkGate.js`
- `Backend/src/config/stagingDatabaseIdentity.js`
- `Backend/src/config/stagingEnvironment.js`
- `Backend/src/routes/gatewayApplicationRoutes.js`
- `Backend/src/services/gatewayApplicationService.js`
- `Backend/src/services/gatewayFinancialGuard.js`
- `Backend/src/services/gatewayLifecycleService.js`
- `Backend/src/services/gatewayOrchestrationService.js`
- `Backend/src/services/gatewayPaymentEvidenceService.js`
- `Backend/src/services/gatewayRouterFactory.js`
- `Backend/src/services/gatewaySettlementService.js`
- `Backend/src/services/payableSdkService.js`
- `Backend/src/tests/payableStagingSdk.test.js`
- `Backend/src/tests/stagingStartupProtection.test.js`
- `Frontend/Customer/src/pages/Checkout.vue`
- `Frontend/Customer/src/services/gatewayPayment.js`
- `Frontend/Customer/src/services/gatewayPayment.test.mjs`
- `Frontend/Customer/src/services/gatewayPaymentFlow.test.mjs`
- `Frontend/Customer/src/services/gatewayPersistentRecovery.test.mjs`
- `Frontend/Customer/tests/stagingSdk-browser.test.mjs`
- `Frontend/Customer/vite.config.js`
- `Frontend/stagingBuild.mjs`
- `docs/PAYABLE_STAGING_SDK.md`

The separate dependency change updates `Backend/package.json`, `Backend/package-lock.json`, `Frontend/package-lock.json` and `Frontend/Customer/package-lock.json`.
