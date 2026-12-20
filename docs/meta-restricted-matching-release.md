# Restricted Meta matching release

Target branch `release/meta-capi-restricted-20261220`. The new mode is off by default. No migrations, new schedulers, proxy changes or catalogue changes are required.

## Production flags and activation gate

Preserve all existing Customer build variables and Meta dataset `28480896388253316`. Keep `VITE_META_CAPI_EXTERNAL_ID_ENABLED=false` until approval. With this flag enabled, legacy advertising choices require an explicit new opt-in. Browser transmission waits for a registered unexpired lease. The lease belongs to the advertising choice and cannot resurrect a revoked credential. The iframe receives the hexadecimal SHA-256 digest only. It is passed to manual Pixel initialization as `external_id`, with automatic event collection disabled.

Keep `META_CAPI_ENABLED=false` and the cron unscheduled for initial publication. After separate activation approval, pair the enabled frontend flag with `META_CAPI_MATCHING_POLICY=external_id_ua`, the same `META_PIXEL_ID`, and the already approved `META_GRAPH_API_VERSION` on the Backend. Supply the access token from the Backend secret store. Leave `META_CAPI_TEST_EVENT_CODE` unset in production. The restricted policy uses User-Agent and the consent digest. It ignores forwarded client IP and rejects old IP-policy queue payloads. The existing IP policy needs separate approval and is not part of this activation.

## Publication and rollback

Use the approved cPanel Git release process. Verify the final commit, installation environment and currently live refs before publication. Back up the current Backend release, Customer asset set, merged Apache configuration and private environment through the operator's ordinary backup procedure. Do not export the access token into a release artifact. Deploy the Backend with CAPI disabled, then the Customer build with the new flag disabled. Preserve the live Apache merge, Meta sandbox headers, payment routes and combo noindex rules. If reverting, stop delivery and restore the prior Customer assets, then the prior Backend release. Do not roll back schema or replay existing events.

After acceptance and approval only, use a separate non-overlapping cPanel cron as the Backend application user. Confirm the absolute flock path and a private writable location for the lock. Example, once per minute:

```sh
cd /home/southwes/southwest-backend && /usr/bin/flock -n /home/southwes/southwest-backend/.meta-purchase-outbox.lock /home/southwes/nodevenv/southwest-backend/26/bin/node scripts/meta-purchase-outbox.js
```

The script keeps its path lock, database identity check, configuration checks and outbox leases. For an emergency stop, disable cron and CAPI and restart the web release using the normal process. Review unsent data before resuming.

## Acceptance and catalogue checks

Use an authorized test dataset and isolated synthetic fixtures. Record an explicit advertising decision and compare the browser network external ID to the Backend payload byte-for-byte. Confirm the browser SDK does not rehash, normalize away, or discard the provided value. Local tests verify the application digest and iframe handoff, but cannot establish the behavior of Meta's live SDK or its backend. Do not activate until this check passes.

Check analytics-only, rejected and legacy advertising preferences, accepted updated advertising, withdrawal during load, withdrawal across tabs, lease expiry and renewal. Inspect the iframe sandbox and request payloads. Confirm the raw grant, IP, contact data, private URLs and authentication tokens are absent from Meta requests. Confirm one Purchase outcome for equal event names and event IDs from browser and server. Test committed COD, verified PAYable including asynchronous settlement, ordinary and combo baskets, pending and failed payments, and retries. Use test code only in the isolated fixture. Do not set a global test event code on the production worker.

Inspect the latest Meta import history and correlate current warning URLs against recent origin or CDN logs for the generated catalogue JPEG path, including HTTP 429 counts and timing. A previously successful per-image retry cannot establish burst reliability. Keep the current feed URL, schedule, immutable URLs and stock values. If recent logs reproduce rate limiting on the generated images, investigate an operator-reviewed static route scoped to those JPEGs and verify identical URLs, media types and protection boundaries before any migration. Keep hosting security controls in place.

## Local verification

Customer tests passed 242 with 17 skipped, and all 96 Customer service tests passed. The targeted Backend suite passed 257 tests, including the Meta catalogue checks. Disposable MySQL gateway tests passed all 203 on rerun. An earlier run hit the existing Admin notification lease assertion. The combo suite passed 32 tests with four optional browser skips under Node 26. Node 22.0 could not load the existing p-limit dependency in two combo sub-suites. The production Customer client and SSR/SEO build stages passed with a mocked catalogue.

The supported initialization argument is documented in [Meta Pixel event setup](https://developers.facebook.com/docs/facebook-business-extension/fbe/guides/pixel-events). [Meta CAPI parameters](https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/v25.0/) list external ID and recommend hashing. These references do not establish the live browser SDK's handling of an already-hashed value inside this sandbox. Local tests compare the two application hashes, validate the fbq initialization argument, preserve order and event IDs, and suppress pending sends after withdrawal. Network-level live identity equality and current image 429 incidence remain unverified.
