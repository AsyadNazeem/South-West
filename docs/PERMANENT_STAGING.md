# South West permanent staging

Use the remote-verified release SHA recorded in the handover for `integration/complete-project`. A working tree or an earlier SHA is insufficient. These are future operator steps for the online COD store.

| Component | HTTPS origin | cPanel document root |
| --- | --- | --- |
| Customer | https://staging.southwest.lk | `/home/southwes/public_html/southwest-staging-customer` |
| Admin | https://admin-staging.southwest.lk | `/home/southwes/public_html/southwest-staging-admin` |
| API | https://api-staging.southwest.lk | `/home/southwes/public_html/southwest-staging-api` |

## Prepare the private application

1. Confirm the SHA against the integration ref. Obtain the tracked files of that commit in a private release checkout outside the web roots. Preserve the previous release, staging storage, cPanel configuration and all existing dotfiles. Export the staging database and record a restore point before changing it. Store the export outside Git and the web roots.
2. Rotate the password for **southwes_stgapp** before configuring Passenger. A password hash was exposed during setup. Retain grants only on **southwes_staging**. Check database name, authenticated user and grants in the staging session. Keep production credentials out of the staging application.
3. Place the release's Backend contents directly in `/home/southwes/southwest-staging-backend`. The upload root is `/home/southwes/southwest-staging-storage/uploads`; private evidence belongs in `/home/southwes/southwest-staging-storage/private/warranty`. Create missing directories as the Passenger account with owner-only write access. Use 0700 for private directories, 0600 for private files and environment configuration. Public images must be readable by the API process. Check parent traversal permissions and inspect the full trees for symlinks. Never link either tree into production storage. The applications share a Unix account. Startup checks do not prevent that account from changing files later.
4. Select Node.js **26.15.0**, npm **11.21.3** in CloudLinux. Use the activation command shown by cPanel for this staging app. Verify the versions and working directory. Set Passenger application root to the private backend, application URL to the API staging domain at its root, environment to production and startup file to `src/app.js`. Keep web and cron writers stopped until migrations finish. Let Passenger supply its listening port.

In the activated staging backend environment, install the locked runtime and platform-specific optional dependencies.

```sh
cd /home/southwes/southwest-staging-backend
node --version
npm --version
npm ci --omit=dev --include=optional
```

## Configure staging

Set the following in Passenger and make the same values available to the protected migration process. Use a private backend environment file if required. Preserve existing configuration via a private backup and edit it deliberately. Angle-bracket values are placeholders.

```dotenv
APP_ENV=staging
NODE_ENV=production
DB_HOST=localhost
DB_PORT=3306
DB_NAME=southwes_staging
DB_USER=southwes_stgapp
DB_PASSWORD=<rotated-staging-only-password>
CUSTOMER_APP_URL=https://staging.southwest.lk
CUSTOMER_FRONTEND_URL=https://staging.southwest.lk
ADMIN_APP_URL=https://admin-staging.southwest.lk
PUBLIC_SITE_URL=https://staging.southwest.lk
PUBLIC_API_URL=https://api-staging.southwest.lk
FILE_BASE_URL=https://api-staging.southwest.lk
UPLOAD_ROOT=/home/southwes/southwest-staging-storage/uploads
WARRANTY_STORAGE=/home/southwes/southwest-staging-storage/private/warranty
CORS_ORIGINS=https://staging.southwest.lk,https://admin-staging.southwest.lk
JWT_SECRET=<independent-admin-secret>
CUSTOMER_JWT_SECRET=<independent-customer-secret>
CUSTOMER_VERIFICATION_SECRET=<independent-verification-secret>
CHECKOUT_QUOTE_SECRET=<independent-quote-secret>
REVIEW_EMAIL_TOKEN_SECRET=<independent-review-secret>
SANDBOX_DISABLE_EMAILS=true
PAYABLE_LIVE_ENABLED=false
PAYABLE_ENABLED=false
PAYABLE_APPLICATION_ENABLED=false
PAYABLE_SDK_ENABLED=false
PAYABLE_ADMIN_ENABLED=false
PAYABLE_SANDBOX_CHECKOUT_ENABLED=false
PAYABLE_SANDBOX_SETTLEMENT_ENABLED=false
PAYABLE_TEST_ACTUAL_SETTLEMENT=false
LOCAL_CARD_PREVIEW=false
WARRANTY_VIDEO_ENABLED=false
MERCHANT_SYNC_ENABLED=false
REVIEW_EMAIL_ENABLED=false
REVIEW_EMAIL_WORKER_ENABLED=false
```

Create five fresh 32-byte random values in the private hosting session. This command writes a new owner-only file and refuses to replace an existing one. Transfer the entries privately into the staging settings. Keep the generated file out of the release checkout, backups served by HTTP, logs and support messages.

```sh
cd /home/southwes
umask 077
node -e "const fs=require('node:fs'),crypto=require('node:crypto');const names=['JWT_SECRET','CUSTOMER_JWT_SECRET','CUSTOMER_VERIFICATION_SECRET','CHECKOUT_QUOTE_SECRET','REVIEW_EMAIL_TOKEN_SECRET'];fs.writeFileSync('staging-auth.private',names.map(n=>n+'='+crypto.randomBytes(32).toString('hex')).join('\n')+'\n',{flag:'wx',mode:0o600})"
```

Leave SMTP/Brevo credentials, Google credentials, PAYable merchant and business credentials, and remote warranty worker URL/token unset. Keep standalone mail, warranty, Merchant and review jobs out of cron. Runtime validation checks form and uniqueness within staging. Independent generation and private custody establish separation from production.

## Inspect and apply the database release

1. Stop Passenger app writers, cron and any administrative imports. Confirm the restore point covers the stopped database. Confirm this release's migration files match Git. Review the hosted MariaDB version, SQL mode, InnoDB support, generated stored columns, CHECK constraints and foreign key behavior. The local disposable engine was MySQL. Rehearse the eight migrations on a restored disposable copy matching the hosted MariaDB version if compatibility has not been established.
2. From the staging backend directory and environment run `node scripts/staging-migrate.js --inspect`. Expect 163 files, 155 applied and the eight approved gateway migrations pending in timestamp order. With a clean ledger the runner checks for pre-existing gateway objects, a prior start marker and InnoDB unsigned BIGINT primary keys on orders, payments and invoices. Confirm the backup can be restored before execution.
3. With all staging writers still stopped, run `node scripts/staging-migrate.js --apply-staging` once. The one-use database marker serializes cooperating runners and survives interruption. Each completed migration writes its ledger entry. On success run `node scripts/staging-migrate.js --inspect` again and expect 163 applied and zero pending. Retain the marker.
4. On any DDL, connection or ledger failure, keep writers stopped. Capture the sanitized failure and inspect schema, marker and ledger read-only. MariaDB DDL can commit before a ledger write. Recover from the matching pre-release backup and code snapshot or obtain a reviewed recovery plan for the observed schema. Removing the marker, editing the ledger, rerunning the apply command or issuing CLI rollback can destroy evidence and data.

## Build and publish the two SPAs

Use the same private release checkout, retaining `Frontend/shared`, `Frontend/stagingBuild.mjs` and `Frontend/verifyStagingBuild.mjs`. Set `release_dir` to that verified checkout. CloudLinux's npm wrapper previously redirected frontend installs into the backend environment. Use the explicit npm binary and package prefixes below. Confirm the target package directory is writable and its dependency directory is isolated from the backend.

```sh
npm26=/opt/alt/alt-nodejs26/root/usr/bin/npm
"$npm26" --prefix "$release_dir/Frontend/Customer" ci --include=dev --include=optional
"$npm26" --prefix "$release_dir/Frontend/Customer" run build:staging
"$npm26" --prefix "$release_dir/Frontend/Admin" ci --include=dev --include=optional
"$npm26" --prefix "$release_dir/Frontend/Admin" run build:staging
```

The staging API base includes `/api`. Uploaded media uses the API origin with `/uploads/`. These builds omit production PHP routes, static SEO generation, sitemap and server configuration. Each validates its own `dist-staging` output. Review the copy manifest, upload hashed assets first and replace each shell last. Copy only the verified public build files into the matching staging document root. Exclude dotfiles and retain existing hostname restrictions, noindex headers and Directory Privacy rules. Avoid mirror deletion. Confirm the staging customer and admin configurations serve existing files directly and fall back to their own `index.html` on client routes. Keep the API root separate from both SPAs. Inspect the staging directories for obsolete scripts or sitemap files before activation.

## Start and accept

- Start the staging Passenger app. Check the sanitized startup log for both verified database identities and disabled email workers. Confirm the API root responds and the two frontend domains require Directory Privacy credentials. Confirm the API has no Directory Privacy prompt. Confirm HTTPS, host restrictions, directory listing protection, noindex headers, disallow-all robots and deep-link refresh on both sites.
- Open the network panel, sign in and check that API calls use the staging API, relative and legacy upload references use staging storage, and no production analytics or OAuth starts. Verify a known copied product image. Category and brand rows can contain absolute legacy URLs. Compare them with the staging upload inventory, correct missing references only in staging, and record unavailable images. Hosted row contents remain to be inspected.
- Use only synthetic accounts. An existing staging administrator can create a test user under Administration → Users, assign the necessary role and set a unique private password. For an empty sanitized user database, have the authorized database operator bootstrap a synthetic user using the application's bcrypt cost 12 and insert its existing Admin role assignment in the same transaction after checking database identity. Avoid the historical default-password seeders. Test that an ordinary user cannot access admin data.
- Register a synthetic customer with a unique `.invalid` address and a test-only phone and password. Email delivery is suppressed. For registered checkout acceptance, the staging operator can provision that specific synthetic record as verified in the isolated fixture data, confirming its ID and address before setting `email_verified_at`. Preserve the real verification endpoints and authentication rules. Check customer sign-in, order ownership and logout.
- Record synthetic stock on one SKU. Place one guest and one registered COD order with test addresses. Compare the quoted and final totals, ordered variant, stock reservation, order/payment state, order history and admin visibility. Verify duplication protection on a repeated submission, insufficient-stock handling and unchanged neighboring SKUs. Confirm the stock-confirmation response excludes production phone information.
- Confirm no card selector, SDK launch, gateway admin controls, live settlement, refund dispatch, Google login or remote video processing. Check the staging email suppression path and absence of outbound deliveries and cron workers after checkout. Use staging-only logs and synthetic identifiers. Keep email suppressed throughout.

If acceptance fails, stop staging writers. Restore the previous frontend release, protected server configuration and backend together. A schema regression requires a coordinated database and storage recovery point. Preserve new staging activity for review before restoring a backup.

## Future PAYable sandbox acceptance

Keep COD-only flags in place until a separately reviewed sandbox release. Direct API authentication previously returned HTTP 404 Invalid Authentication. The hosted SDK page loaded but card attempts returned HTTP 401 Invalid Authentication. Refund authentication is unresolved. No successful provider sandbox payment or refund has been demonstrated. Provider support must confirm the registered testing domain, token/domain binding, Advanced plan entitlement and Business Token permissions. Localhost is unsupported.

Resolve the SDK's same-origin requirement for separate customer and API domains, the Directory Privacy challenge on the customer return route, and provider access to the API callback. Review Direct API attempt provenance, signature validation, replay handling and settlement eligibility. Test against sanctioned sandbox credentials and synthetic fixtures only after separate authorization. Capture redacted provider evidence for a successful sandbox payment and refund, reconcile balances and invoices, and verify idempotency before proposing activation.
