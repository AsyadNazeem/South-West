# PAYable Direct API migration

South West previously used JSDK for authorized staging card checkout and the Direct API client for injected test checkout. The backend now selects one transport explicitly, with Direct API as the default configuration for future deployments. The legacy staging JSDK flags continue to select JSDK when the new setting is absent. Customer checkout, hosted redirect validation, return handling and guest recovery use the existing frontend routes.

## Contract

| Operation | Sandbox | Live configuration reference |
|---|---|---|
| Business authentication | `https://sandboxipgpayment.payable.lk/ipg/auth/direct-api` | `https://ipgpayment.payable.lk/ipg/auth/direct-api` |
| One-time checkout | `https://sandboxipgpayment.payable.lk/ipg/sandbox/direct-api` | `https://ipgpayment.payable.lk/ipg/pro/direct-api` |

Direct authentication sends the Base64-encoded Business Key and Token pair in the authorization header, with the web HTTPS origin and client-credentials grant in JSON. PAYable's example uses the encoded pair without a `Basic` prefix. The session request uses the returned Bearer token. Tokens are scoped per client and operation, refreshed before expiry, and never returned to the browser. The client signs the checkout using the Merchant Token, posts the server-calculated two-decimal LKR amount, and validates the pending session response and provider HTTPS hosted URL. See the [PAYable authentication documentation](https://dev-developers.payable.lk/docs/ipg-direct-api/authentication) and [published hosted session guide](https://github.com/nishani-dissanayake/IPG-Direct-API-Docs/blob/main/README.md#2-create-a-checkout-session).

The application commits an order-scoped attempt before provider dispatch. One attempt blocks another possible charge, including after a timeout, bad response or crash. Direct API never falls back to JSDK. The hosted session response and browser return never commit payment. The same signed webhook parser and evidence store handle callbacks. The Direct API staging gate allows evidence intake only. The existing, separately gated JSDK settlement path retains its own provenance requirement. The Direct API fixture goes through the shared settlement transaction, reservations, invoice and notification outbox. See the [PAYable webhook contract](https://dev-developers.payable.lk/docs/ipg-direct-api/webhooks).

## Selection and scope

- `PAYABLE_TRANSPORT=direct_api` selects Direct API. `PAYABLE_TRANSPORT=jsdk` selects JSDK. Set the legacy `PAYABLE_SDK_ENABLED` flag consistently if present. A conflicting or unsupported selection fails closed.
- Direct API credentials are server-only. Use the sandbox Merchant Key and Token and the sandbox Business Key and Token for the authorized environment. A refund webhook is independent of checkout. Keep live credentials out of local and staging configuration. The client refuses live execution even if the legacy live flag is set.
- Genuine Direct API dispatch is restricted to the existing identified staging environment and a separate opt-in. Regular localhost remains fixture-only for Direct API. Runtime database identity is checked before creating an attempt, before transport, and inside locked lifecycle transitions.
- `payable_direct_sandbox` identifies newly dispatched Direct API attempts. Earlier attempts retain their stored provenance. Admin lists and filters distinguish the transports. Existing financial, refund and paid-invoice guards do not admit unsettled Direct attempts. The historical SDK and fixture totals keep their prior provenance scopes.
- Existing JSDK switchback remains safe only where the same callbacks and merchant signing identity are still approved. A switch does not authorize retrying old attempts, rewriting provenance or discarding evidence.

## Local verification

Run the targeted gateway and PAYable Node suites and `bash Backend/scripts/run-gateway-disposable-mysql.sh` from the repository. The injected transport checks Business authentication, bearer authorization, signed payload, ambiguous dispatch and duplicate prevention. The disposable checkout harness covers registered and guest checkout through signed evidence and the shared financial transaction. No live credentials, local business database or genuine provider requests are required.

## Future staging acceptance

1. Obtain separate staging authorization and confirm with PAYable the Advanced plan and Business Token permissions, exact approved customer origin and API callback URL, acceptable hosted URL and response shape, and approved sandbox payment method.
2. Resolve the hosting-level browser challenge on machine callbacks through the hosting owner and verify an authenticated provider POST reaches the exact endpoint and receives the expected acknowledgement. Changing checkout transport does not change webhook routing.
3. Rehearse and apply migration `20261215130000-add-payable-direct-attempt-provenance.js` using the verified staging migration runner. Use the staging Customer build with its existing `SW_STAGING_SDK=true` build switch, which enables hosted staging card checkout capability for either selected backend transport. It carries no merchant credentials.
4. In a separately approved staging window, select `PAYABLE_TRANSPORT=direct_api`, set `PAYABLE_STAGING_DIRECT_API_ENABLED=true`, `PAYABLE_STAGING_SDK_ENABLED=false`, `PAYABLE_SDK_ENABLED=false` and the existing staging application and sandbox checkout flags. Use the existing exact staging origins, return path, callback path and logo settings. Keep sandbox settlement and live execution disabled and email suppression enabled.
5. Verify one approved sandbox checkout, hosted redirect, signed callback, evidence persistence and unchanged financial state. Preserve all existing JSDK attempts and stock reservations. Obtain separate approval and review before enabling a genuine Direct API settlement mapping.
6. To stop Direct API acceptance, disable its activation and preserve attempts and evidence. Re-enable JSDK only under the previously approved settings and merchant identity. Leave the additive provenance migration applied if any Direct API attempt exists.

Production remains gated on separate deployment approval and verified live credentials and domains, callback accessibility, status semantics, settlement mapping, bank reconciliation, refund authorization, and controlled notification release. No authoritative payment status or irreversible finality contract applicable to this Direct API merchant was established by the public checkout and webhook documentation. The separately documented Merchant API status and SDK status examples do not establish that contract. There is no new inquiry, automatic terminal recovery or provider refund execution in this migration.

## Evidence-only staging configuration

Retain the existing isolated staging storage, credentials and authentication secrets. The following values are required for Direct API activation. Supply credentials only in the protected backend environment.

```dotenv
APP_ENV=staging
NODE_ENV=production
DB_HOST=localhost
DB_PORT=3306
DB_NAME=southwes_staging
DB_USER=southwes_stgapp
DB_PASSWORD=<staging-database-password>
CUSTOMER_APP_URL=https://staging.southwest.lk
CUSTOMER_FRONTEND_URL=https://staging.southwest.lk
PUBLIC_SITE_URL=https://staging.southwest.lk
ADMIN_APP_URL=https://admin-staging.southwest.lk
PUBLIC_API_URL=https://api-staging.southwest.lk
FILE_BASE_URL=https://api-staging.southwest.lk
CORS_ORIGINS=https://staging.southwest.lk,https://admin-staging.southwest.lk
UPLOAD_ROOT=/home/southwes/southwest-staging-storage/uploads
WARRANTY_STORAGE=/home/southwes/southwest-staging-storage/private/warranty
PAYABLE_TRANSPORT=direct_api
PAYABLE_STAGING_DIRECT_API_ENABLED=true
PAYABLE_STAGING_SDK_ENABLED=false
PAYABLE_SDK_ENABLED=false
PAYABLE_ENABLED=true
PAYABLE_APPLICATION_ENABLED=true
PAYABLE_SANDBOX_CHECKOUT_ENABLED=true
PAYABLE_SANDBOX_SETTLEMENT_ENABLED=false
PAYABLE_TEST_ACTUAL_SETTLEMENT=false
PAYABLE_LIVE_ENABLED=false
PAYABLE_ADMIN_ENABLED=false
PAYABLE_STAGING_ADMIN_READONLY_ENABLED=false
LOCAL_CARD_PREVIEW=false
SANDBOX_DISABLE_EMAILS=true
MERCHANT_SYNC_ENABLED=false
REVIEW_EMAIL_ENABLED=false
REVIEW_EMAIL_WORKER_ENABLED=false
WARRANTY_VIDEO_ENABLED=false
PAYABLE_ENVIRONMENT=sandbox
PAYABLE_CURRENCY=LKR
PAYABLE_BASE_URL=https://sandboxipgpayment.payable.lk
PAYABLE_ORIGIN_DOMAIN=https://staging.southwest.lk
PAYABLE_SANDBOX_CALLBACK_ORIGIN=https://staging.southwest.lk
PAYABLE_RETURN_URL=https://staging.southwest.lk/payment-result
PAYABLE_CANCEL_URL=
PAYABLE_WEBHOOK_URL=https://api-staging.southwest.lk/api/gateway/webhooks/payment
PAYABLE_REFUND_WEBHOOK_URL=
PAYABLE_LOGO_URL=https://staging.southwest.lk/SWLogo.png
PAYABLE_MERCHANT_KEY=<sandbox-merchant-key>
PAYABLE_MERCHANT_TOKEN=<sandbox-merchant-token>
PAYABLE_BUSINESS_KEY=<sandbox-business-key>
PAYABLE_BUSINESS_TOKEN=<sandbox-business-token>
```

Use distinct, pre-existing staging-only values for `JWT_SECRET`, `CUSTOMER_JWT_SECRET`, `CUSTOMER_VERIFICATION_SECRET`, `CHECKOUT_QUOTE_SECRET` and `REVIEW_EMAIL_TOKEN_SECRET`. Each must satisfy the staging startup guard. Leave SMTP, OAuth, remote warranty worker configuration and refund callbacks unset. The restricted read-only Admin view may be enabled separately with `PAYABLE_STAGING_ADMIN_READONLY_ENABLED=true`. The customer build uses `SW_STAGING_SDK=true` and the backend selects the transport.

Before accepting a staging change, run `node scripts/staging-migrate.js --inspect` from the authorized staging backend. The runner verifies the existing schema, checks for an interrupted Direct-only release, and verifies the upgraded column before recording the migration. After an authorized `--apply-staging` run, inspect again and confirm zero pending. If interrupted, reconcile the marker, schema and ledger before recovery. For rollback, disable new Direct dispatch and retain the additive schema and every attempt. The runner has no down command. The migration's standalone down path is appropriate only with dispatch quiesced and zero Direct rows.
