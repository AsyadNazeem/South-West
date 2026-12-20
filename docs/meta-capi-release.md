# Meta Conversions API Purchase release

The production reference is `origin/release/meta-pixel-20261220` at `20ce90d2c19559f59c1e7ce79108008f1906214f`. Apply only the CAPI changes to the intended release baseline. The original development checkout contains unrelated changes.

## Privacy decision required before activation

Propose using the checkout browser's IP address and User-Agent as the sole matching fields. Meta requires a browser User-Agent, action source and event source URL for website events. Use the fixed public storefront origin as the event source URL. Do not include account identifiers, personal contact fields, private URLs, payment data, click identifiers or storefront tokens. Confirm the production proxy trust chain supplies the actual client IP and review the privacy notice, consent wording and retention policy before approving this policy. The integration refuses to queue or transmit without explicit operational approval through `META_CAPI_MATCHING_POLICY=ip_ua`.

An advertising opt-in registers an opaque browser grant at the Backend. The server grant lasts up to 24 hours at a time and applies only to this browser and Purchase. While consent and the current grant are valid, the browser renews before expiry, up to 30 days from explicit consent. An expired or revoked grant requires a new explicit choice. Temporary registration failures retry up to four times with bounded backoff. Withdrawal clears the shared preference immediately and retries revocation across tabs and offline recovery where possible. Revocation marks the grant and erases eligible queued matching data when it reaches the API. The worker rechecks consent immediately before delivery. A browser that is offline or closes before revocation reaches the API cannot revoke a server grant immediately. A request already in flight cannot be recalled. The expiry bounds those cases. No browser consent, no completed grant registration, or unavailable server consent means no server event. Records are not created for historical purchases.

## Deployment

1. Review and apply only migration `20261220120000-create-meta-purchase-outbox.js` using the established Backend migration process. It adds two tables and does not modify commerce tables.
2. Deploy Backend before Customer. Keep CAPI disabled. Verify checkout, PAYable, the worker startup and the optional consent endpoint. Publish the Customer build with the existing Pixel and Google settings.
3. For a separately authorized activation, set the variables below in the Backend secret store. Restart all Backend processes. Preserve existing production variables. Keep the test code empty for normal operation. No credentials belong in Vite variables.

```dotenv
META_CAPI_ENABLED=false
META_PIXEL_ID=28480896388253316
META_CAPI_ACCESS_TOKEN=
META_GRAPH_API_VERSION=v26.0
META_CAPI_TEST_EVENT_CODE=
META_CAPI_MATCHING_POLICY=
META_CAPI_TRUSTED_PROXY_IP=
```

Activation additionally requires `NODE_ENV=production` and `APP_ENV=production`. The approved policy value is `ip_ua`. Use the same dataset for the Pixel and CAPI. Restrict outbound traffic to the configured Graph API endpoint. Grant-registration requests are rate limited. The one-shot worker is run by a separate cPanel cron and uses database leases, exponential retry, at most eight attempts and five-second request timeouts. It claims at most ten eligible candidates per run. Redacted diagnostics omit response bodies, credentials, matching data and event IDs.

COD becomes eligible after committed order creation. Card rows are captured at order creation and become eligible only once the order and payment are paid and the matching live PAYable attempt is confirmed. The queue insertion runs on a separate connection after the commerce transaction commits. It cannot roll back an order, reservation, or payment. The browser receives the same event ID even if the queue write has an ambiguous result. A failed insert or crash between commit and enqueue can lose the server conversion. The queue remains durable after a successful insert. Meta is never called by checkout or settlement. Retry reuses the same opaque Purchase ID. The authorized checkout response supplies that ID to the browser; eligible card intents retain it until the browser independently sees the verified paid receipt.

## Test Events

Open Events Manager, select the authorized dataset and open **Test Events**. Use mocked transport for the local test suite. If Meta network testing is separately approved, use a dedicated test dataset and an isolated, approved synthetic fixture, provide the corresponding test code and confirm the server event and browser event use the same event name and ID. Check the server source, positive receipt eligibility, value and currency and review deduplication diagnostics. Leave the production dataset and genuine orders out of the exercise. Remove the test code and disable the test sender afterward. Real delivery and deduplication in Meta remain external checks.

## Stop and rollback

Set `META_CAPI_ENABLED=false` and restart all Backend processes to stop new claims. Allow in-flight requests to finish. If abandoning the release, discard queued events and erase retained matching data under the operator's data-handling procedure before re-enabling. The normal worker clears matching data after delivery, terminal rejection, revocation or expiry and prunes finished rows and expired grants after seven days. A disabled worker does not perform scheduled cleanup. Roll back Customer first, then Backend. Leave the additive tables in place unless a separately approved teardown calls for dropping them. Dropping them deletes queues and grants.

The browser Pixel remains independently consent-gated. Browser delivery can still be lost to ad blockers or a closed tab. Meta acceptance, attribution, or matching quality cannot be inferred from local mocks.


## Production audit and operations

- Passenger handles consent and order creation. It has no delivery timer. Follow the existing paid-invoice cron model with a **separate** job. Do not reuse the invoice transport or change its schedule. Confirm the production runtime provides native Fetch and AbortSignal timeout (Node 22 is the audited runtime), restrict outbound HTTPS to Graph, and verify the canonical Backend path and database identity. The job exits before database access when disabled. After separate approval, the cPanel schedule can invoke once per minute:

  ```sh
  cd /home/southwes/southwest-backend && /absolute/path/to/approved/node scripts/meta-purchase-outbox.js
  ```

- Production has Express `trust proxy = 1`. That setting alone cannot prove the request path. CAPI ignores Express's resolved IP for matching and accepts a single IP only from an explicitly configured immediate socket peer. Confirm ingress overwrites `X-Forwarded-For`, rejects direct access to Node, and uses a dedicated trusted peer before setting `META_CAPI_TRUSTED_PROXY_IP`. A trusted proxy that passes a client-supplied single-value header through would still defeat the safeguard. Leave the feature and matching policy off until the operator has verified spoofed-header rejection through the actual ingress.
- A grant is a high-entropy browser bearer preference scoped to this storefront and Purchase. Origin checking and rate limiting protect the standard browser flow. The authorized checkout endpoint still determines which order may be written. Origin is not authentication for a custom HTTP client, and the grant is not a device attestation. A copied grant can be replayed until it expires or is revoked. A timestamp bounds reuse of the exact token even after its database tombstone is pruned. Legacy Pixel-only choices continue to work for Pixel and require a new explicit preferences save to register a grant. Tabs read the shared choice before checkout or browser delivery. A revoke delivered by any tab invalidates the shared grant. Offline revocation and a request already in flight remain exceptions to immediate server-side revocation.
- The production PAYable settlement service marks the live attempt confirmed, payment and order paid, and evidence settled in a single transaction. The cron observes these committed states on the card candidate inserted after checkout commit. Webhook or reconciliation settlement can therefore create an eligible event after the customer has closed the browser. A failed attempt stays ineligible. If a later attempt receives authoritative successful settlement, the same checkout may become eligible. A refund committed before the delivery check suppresses the event. A refund after transmission cannot retract it.
- Before migration, inspect the production engine, version, backup and migration ledger. DDL uses InnoDB, JSON, DATETIME(3), primary/unique keys and ordinary indexes. The order key prevents duplicate queue rows, the event key preserves uniqueness, and scheduling and grant indexes support worker and revocation queries. There are intentionally no commerce foreign keys, so queue retention cannot block an order purge; the worker joins current order and payment records, and expiry removes orphaned candidates. The migration is recorded once by Sequelize. MySQL DDL autocommits, so an interrupted migration needs operator inspection before retry. MySQL was exercised locally; MariaDB and the actual production engine/version, SQL mode and migration permissions require a deployment preflight.
- Scheduler overlap is safe under successful atomic leases. The worker's retry window is bounded by grant expiry and the eight-attempt cap. Its expiry sweep clears matching data while the worker runs; revocation can also clear data while delivery is disabled. For an extended emergency disable, run an operator-reviewed retention purge of expired or abandoned queue payloads. Stopping cron or disabling CAPI does not itself erase stored data. Approval should cover processor disclosure, data categories, purpose, 24-hour grant, queue cleanup schedule and withdrawal limitations. Review the public privacy notice before enabling.
