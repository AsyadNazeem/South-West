# Local PAYable development

Run the backend and customer frontend in separate terminals from the repository root.

```sh
cd Backend
npm run dev
```

```sh
cd Frontend/Customer
npm run dev -- --host localhost
```

The backend development command loads `Backend/.env.local` before the application's base `.env`. Run from a shell without conflicting exported payment variables. The local profile uses `APP_ENV=development`, `NODE_ENV=development`, `DB_HOST=127.0.0.1`, `DB_PORT=3306`, `DB_NAME=south_west` and `PORT=5001`. It binds the local backend to loopback. Keep the local DB credentials and authentication secrets private.

Use ignored `Frontend/Customer/.env.development.local` with `VITE_API_URL=/api`, `VITE_PAYABLE_SANDBOX=true` and `VITE_LOCAL_CARD_PREVIEW=false`. Vite on localhost:5174 proxies `/api` to `127.0.0.1:5001`. Set `LOCAL_CARD_QUOTATIONS_ENABLED=true` in the ignored backend local profile to show both payment methods and quote card prices even with the sandbox gate closed. In that mode availability reports `{"card":false}`, and selecting Proceed to payment displays a configuration error before an order can be created. The setting does not authorize payment sessions. Staging uses its own SDK deployment profile. The local override is loaded by the development command only.

## Local checkout development

PAYable restricts genuine payment execution from localhost. Use local card quotations and the disposable test harness for application development. Keep genuine SDK session initiation disabled in the regular local profile when the current sandbox investigation is closed. No provider merchant credentials are needed for the simulation.

Keep `PAYABLE_LIVE_ENABLED`, `PAYABLE_STAGING_SDK_ENABLED`, `PAYABLE_SANDBOX_SETTLEMENT_ENABLED`, `PAYABLE_TEST_ACTUAL_SETTLEMENT`, `PAYABLE_ADMIN_ENABLED`, `MERCHANT_SYNC_ENABLED`, `WARRANTY_VIDEO_ENABLED`, `REVIEW_EMAIL_ENABLED`, and `REVIEW_EMAIL_WORKER_ENABLED` false. Keep `SANDBOX_DISABLE_EMAILS=true`. Terminal-failure recovery requires a separately registered trusted finality adapter. The local profile does not register one.

Verify `GET /api/gateway/availability` on port 5001 and via port 5174. With SDK initiation disabled it reports `{"card":false}`. Local card quotations can still be available through the local quotation flag. Use synthetic saved and guest delivery addresses to verify the quotes.

## Isolated lifecycle simulation

Run from the repository root on the approved development branch with Node and MySQL installed.

```sh
bash Backend/scripts/run-gateway-disposable-mysql.sh
cd Frontend/Customer
node --test src/services/gateway*.test.mjs tests/paymentAvailability-parity.test.mjs tests/guestCartSession.test.mjs
```

The shell harness creates a socket-only MySQL server in a temporary directory and a randomized `pg6_test_*` schema. It supplies explicit test-runner authorization. The integrated suite checks the actual server data directory, database name and disabled networking before creating fixtures or dispatching simulated payment requests. The suite uses existing protected routes on an ephemeral loopback port with a dedicated customer JWT secret and an in-memory provider transport. It runs from the temporary directory and does not load application `.env` files. The simulator rejects inherited merchant credentials and never contacts PAYable.

`Backend/src/tests/fixtures/gatewayCheckoutScenario.js` returns deterministic hosted responses and signed notification frames using fixture credentials. The general checkout path creates `synthetic_test` attempts. The separate existing SDK-mapping tests use SDK-shaped attempt provenance and fixture credentials inside a disposable schema. They exercise the genuine status mapping without provider I/O. The scenario uses the real webhook route to persist signed evidence, then invokes the shared isolated settlement service. No mock settlement route is registered.

Registered and guest card tests assert the quoted amount and unpaid order, pending payment and held stock before settlement. Eligible success consumes one reservation and records one deduction, one settled invoice and one paid outbox entry. Duplicates and concurrent settlement must have the same financial result. The paid invoice delivery test captures the document and delivery metadata in memory, verifies a retry and uses the stable outbox idempotency key. Ordinary SMTP stays disconnected from this worker until an approved transport can deduplicate external delivery.

The existing PAYable sandbox attempt remains unresolved in the normal local database. Preserve order 36, payment 20, invoice 20, attempt 7 and reservation 2 for SKU `SWV-000235-AmpConnectorTransparent`, expected amount LKR 470.00. Do not associate fixture evidence with this attempt or release stock based on a timeout or browser return.

## Genuine acceptance

Follow [the staging SDK runbook](PAYABLE_STAGING_SDK.md) on a separately approved release. Confirm provider-approved HTTPS domains and callback, return and logo URLs, sandbox-only merchant credentials and sanctioned test card instructions. Verify the staging database, private storage, approved migration ledger, independent auth secrets, email suppression and isolation from production before opening access. Inspect the migration plan for the release, including the stock reservation migration, using the staging migration inspector. Keep settlement disabled for evidence-only verification. Enable controlled staging settlement only with separate approval after confirming genuine signed delivery and acknowledgement. PAYable's verified terminal finality and redelivery contracts are still required for genuine recovery. Local simulation provides no evidence of provider acceptance.

## Phase 2 payment outcomes

Provider status, verified evidence, attempt state, local financial state and reconciliation are separate. The browser return only opens status recovery. It cannot confirm success, failure, cancellation or expiry. The webhook parser preserves signed wire strings. A valid signature permits evidence ingestion. The shared settlement transaction still checks the merchant invoice, order and payment associations, amount, LKR currency, provider references, attempt provenance, invoice and stock reservation before writing financial state.

| Observation | Application outcome and permitted transition |
| --- | --- |
| No attempt, or session requested | Pending financial state. A dispatched or uncertain attempt blocks redispatch under the existing first-attempt rule. |
| Hosted session created | Awaiting payment. The held reservation and draft invoice remain in place. |
| Matching signed success candidate recorded | Pending verification until the settlement gate and database checks authorize settlement. |
| Eligible verified success | Confirmed attempt, paid order and payment, paid invoice, consumed reservation, one physical deduction, one sale movement and one paid outbox row. |
| Signed non-success, unsupported status, timeout or closed browser | Unconfirmed or under review. A timeout records an unknown attempt. None can settle or release stock. |
| Independently verified irreversible failure | The existing authorized recovery service can release once and write the audit. A definitive customer failure label requires the matching persisted audit. |
| Cancellation | Fixture finality exercises the same terminal release invariant. Current genuine mapping and schema do not establish a separate verified cancellation. Browser cancellation never supplies finality. |
| Invalid signature | Reject without persisting eligible evidence or changing financial or inventory state. |
| Signed amount or reference mismatch, conflict, or success after a safe release | Preserve the financial state and use the reconciliation journal. A consistent settled payment retains its confirmed customer display. Operators see later material conflicts separately. |
| Duplicate or concurrent delivery | Deduplicate evidence and serialize settlement. Keep one financial result, inventory movement and outbox row. |

The existing SDK mapping and the Phase 2C Direct API fixture use status code `1` as a settlement candidate. Code `2` is signed non-success and cannot establish irreversible failure on its own. Older isolated service fixtures still use `9001`. Fixture pending and cancellation scenarios do not document genuine provider status codes.

Registered and guest payment result pages show a server-verified order reference and amount only after consistent settlement. Registered owners can open My Orders. Guest recovery retains scoped read-only access. The admin order detail displays financial state and gateway outcome separately. Authorized customer order details show the card invoice record and outstanding balance when a unique invoice is available.

Run the disposable and frontend commands above and verify both frontend staging builds from the approved checkout. Genuine signed delivery, provider-only terminal finality, controlled staging settlement and external paid email delivery require separate acceptance. Full terminal recovery, abandoned checkout expiration, retries, notification deployment, gateway administration and refunds remain later phases.

## Phase 2C Direct API contract

The checkout integration suite exercises the existing Direct API client against the injected fixture transport. It checks Business authentication, the authorized origin, short-lived bearer authentication, the two-decimal LKR payload and merchant signature, registered and guest checkout, and the hosted response. It supplies a numeric success code through the actual webhook parser and invokes the existing settlement transaction on disposable MySQL. Evidence remains fixture-signed and attempts retain `synthetic_test` provenance. The suite also rejects valid fixture signatures on an SDK-provenance record. Neither the fixture nor its success mapping is activated by regular application startup. [Direct authentication](https://dev-developers.payable.lk/docs/ipg-direct-api/authentication) · [Direct API session contract](https://github.com/nishani-dissanayake/IPG-Direct-API-Docs/blob/main/README.md#2-create-a-checkout-session) · [Direct API webhooks](https://dev-developers.payable.lk/docs/ipg-direct-api/webhooks)

Use `bash Backend/scripts/run-gateway-disposable-mysql.sh` for the integrated suite and `cd Backend && node --test src/tests/payableClient.test.js` for the injected client tests. One-time checkout uses fixture Merchant and Business credentials and requires no refund webhook configuration. Refund preparation still requires that configuration.

The hosted Direct API merchant contract still needs confirmation for the issued credentials, approved HTTPS domains, provider limits, authoritative inquiry, finality, expiry, callback redelivery and sandbox card instructions. Staging transport selection and genuine acceptance belong to Phase 10. Leave the unresolved historical sandbox order and its reservation untouched.

## Phase 3 failed and cancelled payment recovery

A verified status-2 card result records a provider attempt failure. The signed evidence retains original references and amount. A matching observation can appear as an unsuccessful card attempt on registered and guest payment status and on admin order details. The payment session stays unconfirmed and the reservation, invoice, online revenue and paid outbox stay unchanged. A later eligible signed success can still settle once. Invalid or conflicting evidence follows existing rejection or reconciliation rules.

A browser cancellation query is only a navigation hint. The result page explains the uncertainty and hides its resume control on that return. It does not persist a customer cancellation or alter the administrator's financial view. Unknown states and timeouts retain stock and block another dispatch after a session attempt.

The existing authorized recovery service can distinguish independently verified failure from independently verified cancellation using existing attempt and payment states. Both require signed corroborating evidence and trusted finality for its exact digest, and release stock once within the audited transaction. A cancelled payment remains unpaid at the order and invoice level. Late success after release enters reconciliation. The cancellation case is exercised with isolated fixtures only, and no genuine finality adapter is registered.

PAYable's Direct API guide covers checkout and signed callbacks. The separate Merchant API status example shows failed transaction attempts while the session remains pending. That example does not establish an applicable, authoritative Direct API inquiry or cancellation contract. Before connecting a genuine adapter, obtain the supported endpoint and credentials, merchant and session correlation fields, status lifetimes, irreversible failure and cancellation semantics, authenticated evidence format, and late success and redelivery rules. No genuine status inquiry or recovery was attempted. [Direct API guide](https://github.com/nishani-dissanayake/IPG-Direct-API-Docs/blob/main/README.md) · [Merchant API status examples](https://github.com/payable/ipg-merchant-apis#2-check-payment-status)

Run the existing disposable MySQL and frontend suites described above. Retry, abandoned-session expiry and genuine sandbox acceptance remain separate phases.

## Phase 4 abandoned payment handling

The authorized payment status, registered order detail and admin order detail project a separate checkout activity indicator. For an unpaid pending card order, age is measured from the persisted creation time of its outstanding payment attempt. If no attempt exists, the order creation time is used. These timestamps record actions the application observed. They cannot establish whether the customer reached PAYable, lost connectivity, closed the browser, declined a card, or simply left the tab open. Reloading or checking the result is read-only and does not reset the timestamp.

Set `PAYABLE_CHECKOUT_INACTIVITY_MINUTES` to an integer from 1 to 10080. Missing or invalid input falls back to 30 minutes. The indicator becomes inactive when the elapsed time reaches the threshold. No data is written when the indicator changes, and no worker, migration or browser unload handler is needed. This is a monitoring and display threshold. It supplies no provider status or expiry guarantee.

Keep inactive and uncertain sessions unpaid, with the draft invoice and stock reservation intact. An existing attempt continues to block a second dispatch. The existing registered resume path remains available only where the backend confirms the order has no payment attempt. The status page and My Orders show inactivity separately from decline, pending verification or reconciliation. Guest recovery stays scoped to its existing token and does not require an account. A browser cancellation hint cannot replace these states. Once settlement or trusted terminal recovery establishes a financial outcome, the inactivity indicator no longer appears. The shared audited recovery path remains the only release mechanism for a dispatched session.

Local verification backdates disposable registered and guest attempts, checks repeated authorized reads, payment and inventory invariants, and verifies that late signed success settles once with no remaining inactivity indicator. The compiled browser test verifies guest recovery and refresh using intercepted fixture responses. See the commands above. The genuine provider expiry and irreversible finality contract remains a Phase 10 dependency. Do not alter sandbox order 36 or reservation 2 as part of inactivity handling.

## Phase 5 Continue Checkout

Continue Checkout reuses the existing provisional order, pending card payment, draft invoice and stock reservation to dispatch the **first** payment attempt. It requires an authorized registered owner or the original order-scoped guest checkout token. The longer-lived guest recovery token can read status only. When registered authentication expires, sign in again to recover context for the same order. Persistent browser state stores no hosted URL or provider credentials.

The status endpoint returns an explicit action and reason. The session endpoint repeats the authorization and eligibility checks in the existing order, payment and attempt locking sequence. It verifies a unique, matching unpaid invoice, the archived subtotal, discounts, taxes, shipping and total, and a complete reservation backed by active online stock and active catalogue entries. First dispatch uses the original server-approved commercial terms. Changes to the current catalogue price alone do not rewrite the original terms. Any inconsistent snapshot requires review.

| Backend decision | Behaviour |
| --- | --- |
| First dispatch available | Continue Checkout may request one provider session using the original order and payable amount. |
| Existing pending, declined, inactive or unknown attempt | Keep the earlier attempt and hold. A timeout, ambiguous transport result or browser return does not authorize redispatch. |
| Verified terminal outcome | Keep the recovery audit. The retry remains unavailable. |
| Reconciliation required, missing stock or inconsistent terms | Block dispatch and report the relevant reason. |
| Paid, refunded or otherwise ineligible | Block dispatch. |
| Guest read-only recovery | Show the outcome. Dispatch requires the original checkout authorization. |

Concurrent first-dispatch requests serialize on the order. Exactly one provider request is allowed. Admin order details display the sanitized attempt history, financial outcome and continuation decision. Existing reconciliation handles late success after an audited release. Existing exactly-once settlement handles success from an unresolved earlier session and duplicate evidence. This phase adds no replacement attempt, stock reacquisition, repricing workflow or migration.

[PAYable’s hosted checkout instructions](https://github.com/nishani-dissanayake/IPG-Direct-API-Docs/blob/main/README.md#3-open-the-hosted-checkout) describe opening the URL supplied during session creation. Phase 10 requires confirmation of whether a dispatched URL can be reopened, what proves its validity or expiry, whether an authenticated inquiry can establish irreversible failure or cancellation, and how provider idempotency and duplicate charges behave. Any future replacement design must tie finality to each earlier attempt, re-quote changed terms with customer approval, reacquire inventory atomically, preserve earlier attempt evidence, and record unexpected later success for reconciliation. A timeout or authenticated observation with unspecified finality is insufficient.

The disposable integration suite covers concurrent registered and guest first dispatch, invoice tampering, disabled catalogue entries, held stock and blocked redispatch. The compiled browser test uses intercepted responses to verify the action and cancellation handling. The normal local database and historical order 36 stay outside these tests.

## Phase 6 payment notifications

A committed card settlement marks the payment, order and invoice paid, consumes stock and inserts one paid-invoice outbox record in the same transaction. The outbox uses payment ID as its primary key and invoice ID as a unique key. Delivery uses the stable logical key `gateway-payment-confirmed:<payment id>`. The existing invoice PDF renderer reads the exact saved invoice and rechecks payment, order and invoice associations, status, totals, discounts, tax, delivery charge and zero balance before the worker attaches a final PDF. Delivery does not change financial, inventory or invoice records.

| Outcome | Customer handling | Operator handling |
| --- | --- | --- |
| Eligible verified card success, including late success while the stock hold is intact | Confirmed status and one paid-invoice notification | Delivery status on authorized order details |
| Trusted, audited irreversible failure or cancellation | Existing authoritative in-app status | Existing recovery audit. No paid invoice or additional outbound event |
| Signed decline with the session unresolved | Existing unsuccessful-attempt status | Existing attempt status |
| Browser cancellation, pending or unknown outcome, timeout or apparent inactivity | Existing unconfirmed status | Existing attempt and evidence history |
| Late success following audited stock release or conflicting evidence | Existing reconciliation status when unsettled. An already settled order retains confirmed payment status | Existing reconciliation journal. An undelivered event is blocked while material evidence requires review |
| Duplicate callback | Existing status | Existing evidence deduplication. No additional paid notification |
| Delivery failure | Paid status and existing account or guest recovery access | Masked recipient, attempts, scheduling and sanitized failure category on order details |
| COD | Existing order confirmation policy | Existing COD workflow. Outside the gateway paid-invoice outbox |

The registered recipient is the authenticated account address saved during checkout. Delivery additionally requires the active account's currently verified address to match the snapshot. Older registered orders lacking a snapshot and missing, invalid or changed recipients require operator review. Delivery never falls back to a current address that differs from the snapshot. Guest delivery uses the address supplied in the authorized checkout, never a browser return parameter. Guest checkout input is not proof of third-party mailbox ownership. There is no new outbound terminal notice for any profile.

### Worker operations

Normal app startup registers no gateway outbox scheduler or external transport. There is no environment variable that activates external gateway email. The disposable integration harness invokes `deliverNextPaidInvoice` using an in-memory acceptance fixture. It reuses the socket-only test database and fixture guard above. Ordinary local sandbox and staging email suppression stay in place. SMTP is not attached to this outbox. The legacy paid-invoice helper is not a second route for PAYable settlement notifications.

For a later approved release, run the existing processor from a separately supervised worker with an approved transport. Use the internal `runPaidInvoiceWorker({ models, transport, signal })` polling entry point. Pass the supervisor's shutdown signal and let a stop finish the in-flight claim. On restart the worker resumes from the database. The default idle poll interval is five seconds. Configure the retry policy explicitly in the worker composition if the defaults are unsuitable. Application startup and client requests must not be used to retry failed events.

The default claim lease is five minutes. The worker commits a `FOR UPDATE SKIP LOCKED` claim before rendering or calling the transport and acknowledges with the same claim token. The default timeout is 30 seconds and the default limit is five attempts. Known non-acceptance, preparation or render errors and invalid documents receive exponential backoff starting at one minute, capped at one hour. Invalid, changed or rejected recipients and financial association conflicts fail immediately. Unknown exceptions, timeouts, missing transport acknowledgment and expired leases can represent accepted delivery. They stop for operator review unless a specifically approved transport can deduplicate the stable key for the whole replay window and resolve duplicate acknowledgment. Test fixtures may opt into that behaviour. A transport must return `{ accepted: true }` and may include a safe acceptance reference. A successful result records transport acceptance. Customer receipt remains unconfirmed.

The order details view is protected by the existing order permissions. It shows gateway notification status, a masked recipient, attempt count, timestamps, retry eligibility, categorized failures and a masked acceptance reference. A claim with an expired lease is reviewed on the next worker poll. A failed row is retained. Review the row and correlate with the transport's own acceptance records before deciding any operator recovery. This phase exposes no resend action. Apply the additive `20261215100000-add-gateway-outbox-delivery-metadata.js` migration before worker acceptance. Its rollback refuses to discard recorded delivery metadata.

### Genuine staging acceptance

Rehearse the new migration on the staging database engine version, confirm the approved ledger and verify the staging order view. Keep external email suppression active for payment acceptance. Confirm provider-approved isolated checkout and signed webhook routing under the Phase 10 plan. Separately approve a test inbox or provider capture environment, a documented deduplication and acceptance contract, a supervised worker and alerting for stale claims and terminal rows. Exercise concurrent claims and crashes before and after transport acceptance against the approved capture environment. Review routing, data retention, delivery timeouts and operational controls before any release to real recipients.

Phase 5 remains partial. Dispatched hosted-session reuse, replacement attempts, stock reacquisition and cross-attempt reconciliation remain outstanding.

## Phase 7 Admin Payment Gateway

Open **Payment Gateway** in the Admin sidebar for Overview, Transactions, Payment Attempts, Unresolved Payments, Reconciliation, Notifications, Audit Log and Integration Status. The module uses the existing `/api/gateway-admin` router and its existing `PAYABLE_ADMIN_ENABLED` local gate. The existing permanent staging guard still limits gateway admin routes to authorized terminal recovery where enabled. Phase 10 requires a separate review of staging module exposure.

| Operation | Backend permission |
| --- | --- |
| View gateway metrics, transactions, attempts, unresolved payments, reconciliation, notification metadata, operational audit and integration flags | Authenticated admin with `payments.view` |
| Record an operational review decision using a structured reason | `payments.view` and `payments.update` |
| Open full order and invoice screens | The existing `orders.view` or `invoices.view` permission |
| Request provider inquiry, financial corrections, refund dispatch, forced stock release or notification resend through this module | Unavailable |

Read routes return explicit projections. Transaction detail contains at most 50 attempts, 50 evidence summaries, 50 operational audit entries, 50 recovery entries and 10 invoices. The projections omit signed hashes, merchant keys, provider bearer tokens, guest recovery credentials and full recipient email addresses. Provider order and transaction references are shown on the associated attempt. The integration page shows environment and flags, credential presence and callback origins only. The flag values may be true while the runtime security checks still block checkout or settlement.

### Metrics and filters

Dates are Colombo calendar days, with a default window of 30 days and a maximum of 93. Listings return a maximum of 50 records per page and cap the offset at 5,000. Sort uses the timestamp and row ID. Search requires an exact order, payment or merchant invoice reference. Transactions, attempts and queues have bounded filters for customer type, state, provenance, reconciliation and notification status. Existing foreign key and ledger indexes support lookups. No new table or migration is required for Phase 7. Recheck query plans at staging volume before broadening access.

- Attempt totals, unique attempted orders, signed-decline observations and verified terminal outcomes use the attempt creation date. A signed decline counts at most once per attempt and can coexist with later success.
- Settled count and gross LKR value use the payment date. One unique card payment counts only if an associated PAYable sandbox attempt corroborates the financial state, amount and provider transaction reference. The gross amount includes a settled payment subsequently refunded. Existing accounting and net revenue reports remain authoritative for refunds.
- Unresolved and apparently inactive counts describe the current state of card orders created in the period. The inactivity threshold is the existing `PAYABLE_CHECKOUT_INACTIVITY_MINUTES` value, with a 30-minute fallback. It measures age only. A never-dispatched order and an unresolved provider attempt stay distinguishable.
- Reconciliation and notification metric counts describe the current state for orders created in the period. The reconciliation case count and list use the first detection date. It lists persisted material payment conflicts backed by verified evidence. Unmapped-only observations remain in attempt and evidence history. Notification lists show the paid invoice event, current lease, acceptance and retry timing. An exhausted retry-eligible failure and ambiguous acceptance remain distinct operational filters.
- The audit list uses each record’s timestamp and combines persisted attempt creation, verified evidence, settlement, recovery and conflict records with operational review decisions and the latest recorded notification attempt or acceptance. Transaction detail links the underlying histories. It does not treat a browser cancellation hint as a durable provider observation.

### Operational review

Use **Record review** to acknowledge, investigate, escalate or complete an operational review. Structured reasons cover reviewing evidence, recording an observation, asking PAYable for clarification and escalating to Finance. The operator identity comes from the authenticated request. The existing audit log stores case ID, action, previous and new review state, reason and timestamp. Recording review does not change the persisted financial conflict or financial records. The module has no free-form input that could capture accidentally pasted payment credentials.

An ambiguous delivery must be reviewed against independent transport records. Accepted, actively claimed, ambiguous or financially blocked events have no administrative retry action. Phase 6 still requires an approved transport with documented deduplication, a capture destination and a supervised worker before genuine notifications can be tested.

PAYable’s [public Direct API guide](https://github.com/nishani-dissanayake/IPG-Direct-API-Docs/blob/main/README.md) and [Direct API webhook documentation](https://dev-developers.payable.lk/docs/ipg-direct-api/webhooks) describe session creation and signed notifications. These references do not establish an authenticated irreversible-finality inquiry for this Direct API integration. Confirm the applicable merchant inquiry and finality contract with PAYable before adding provider status controls. Phase 5 still lacks hosted reopening, replacement attempts, reservation reacquisition and cross-attempt reconciliation.

Phase 8 should build on the existing refund ledger and audited reconciliation, with separate authorization, balance limits and provider evidence. Verify the supported refund contract and fixture behaviour before allowing any dispatch. For Phase 10, verify provider-approved HTTPS, sandbox-only credentials, signed webhook receipt, an isolated database, environment flags and roles, notification capture and query plans. Preserve the historical sandbox attempt and hold throughout local development.

### Phase 7 investigation of the 21 prior skips

The five SQL skips required an explicitly supplied private MySQL socket. The warranty fixture uses `WARRANTY_TEST_SOCKET`. The storefront fixtures use `SW_TEST_DB_SOCKET` and `SW_TEST_DB_DATADIR`, and product URL migration safety specifically requires a Phase 3C fixture root. They were exercised with fresh socket-only databases and their original safety assertions.

| Previously skipped SQL test | Required isolated fixture |
| --- | --- |
| warranty purchase, submissions, permissions, archives and notification retries | Warranty socket and generated schema |
| migration retries, concurrent collisions, renames, deletion and retained URL reservations | Empty storefront socket and datadir |
| product URL lifecycle on an isolated SQL engine and HTTP server | Empty storefront socket and loopback HTTP |
| product URL migration safety requires an isolated SQL fixture | Dedicated Phase 3C socket and datadir. Running with the fixture executes its individual migration cases |
| real landing endpoints apply storefront eligibility, ordered boundaries, hierarchy and genuine error responses | Empty storefront socket and loopback HTTP |

Twelve browser cases required `CHROME_BIN`. Several also required `PLAYWRIGHT_MODULE=playwright-core`, and the payment case required the compiled staging bundle with `SW_STAGING_SDK=true`. Repeated runs used intercepted fixture requests. The Home layout case passed when run alone after the parallel run timed out. My Reviews and product metadata passed using a freshly compiled temporary fixture bundle after the existing build failed image decoding and its SEO source check.

- account routes at six widths and customer workflows
- late promotion data keeps the benefits strip in place at mobile and desktop widths
- information pages work before JavaScript, on refresh and through footer navigation
- landing hydration, numbered navigation, history, filtering and temporary failure
- My Reviews loads both linked photos and omits the gallery for a text-only review
- product cards reuse primary gallery variants and preserve original-only slides
- built product heads match hydration, related-product navigation and refresh
- new and renamed products resolve by UUID on navigation and refresh
- Shop discovery and navigation before and after JavaScript on desktop and mobile
- compiled staging checkout follows backend capability and ignores forged return status
- built product selects connector, resets quantity and sends its SKU on all purchase paths
- guest checkout review shows both authoritative COD lines and hides unavailable providers

Four serving tests remain skipped. They require `SEO_TEST_HTTP` and `SEO_TEST_TLS` pointing to a dedicated loopback Apache storefront fixture, including canonical generated HTML and local Shop/taxonomy route handlers. No matching fixture listeners were available for this run. No hosted endpoint was substituted.

- storefront HTTP status, canonical HTML and normalization across hosts
- Shop page aliases, missing pages and filter responses have explicit server behaviour
- tracking-only Shop requests retain the landing page and clean canonical
- taxonomy gateway preserves tracking and returns authoritative statuses

## Phase 9.6.5 synthetic replacement and checkout continuation

Normal registered and guest checkout still supports first dispatch after authorized order, invoice and reservation checks. A previous provider session remains unresolved until independent authority proves an irreversible outcome. A browser return, abandonment, time elapsed, network failure, missing notification or signed card decline does not authorize another charge. The existing PAYable SDK and Direct API production-facing configuration have no replacement or hosted-session reopening capability.

The disposable checkout harness injects a Direct API transport, a terminal-outcome verifier and a separate replacement authorizer. Replacement is available only in test mode after verifying the actual socket-only disposable MySQL instance. The historical attempt must have matching synthetic provenance, order and payment identity, LKR amount, recorded terminal outcome, and a recovered evidence digest with an audit record. Failure, cancellation and expiry are fixture outcomes. Expiry does not derive from the clock or from a genuine PAYable status code. Intake of any earlier success or material conflict blocks an unsettled replacement.

The customer can start a replacement only when an authorized status response returns `dispatch_replacement` with the previous attempt identifier. The session POST binds to that identifier under the order lock. A repeated or stale POST cannot create another attempt or recover a hosted URL. An uncertain dispatch is held for review. A rolled-back MySQL deadlock during fixture reservation can retry the database transaction once before any hosted request occurs. The recovery token remains read-only. The synthetic guest route can retain the original short-lived, order-scoped authorization in the same browser session. The longer-lived storage continues to hold only read-only recovery.

The replacement transaction checks the original unpaid invoice, reuses the checkout pricing and delivery rules and revalidates existing campaign and promo-code eligibility. The order's existing promo redemption can be honored within its original terms without redeeming the code again. If catalogue prices, discounts, shipping or the resulting payable terms change, the customer must review a new checkout quote. The original payment and invoice amounts are preserved. The stock check locks the original variant and location allocation, holds only units that are actually available, and reuses an intact reservation without adding a second hold. It does not relocate a released reservation to another stock row. Stock rehold, pending payment reset and new attempt creation commit or roll back together.

Only the latest eligible synthetic attempt can settle after independently audited terminal history. The existing settlement writes one payment, invoice, stock consumption and paid notification event. A signed success from an older attempt enters reconciliation. An already settled replacement keeps its financial state and its customer receipt, with a separate review indicator. The online sales report still counts the paid order once. The scoped financial report, refund services, fulfilment guard and external notification worker remain conservative on multi-attempt records pending a separately verified operational policy.

Phase 10 still needs the merchant-specific inquiry and finality contract, explicit replacement authorization and idempotency semantics, and documented hosted-session reopening and expiry behaviour. No provider capability is inferred from the local fixtures. The normal database, historical order 36 and its associated records are outside this workflow.

## Phase 9.6.6 refund request and approval

In Admin **Payment Gateway → Refund Management**, look up the exact order or payment reference, using dates for older payments, or inspect a payment from the refund list. A confirmed card payment needs a single matching PAYable attempt, verified stored settlement evidence, consistent payment and invoice amounts and completed refund adjustments, sandbox provenance and no unresolved financial conflict. A payment with multiple attempts remains blocked, including a successfully settled synthetic replacement.

`payments.view` grants read access. `payments.create` permits a refund request and withdrawal by its creator. `payments.update` permits approval, rejection and preparation by a different operator. Both mutation permissions also require `payments.view`. The interface and API enforce these rules independently. The phase adds no automatic role grants.

The request transaction locks the order, payment, attempt and refunds. It creates one pending refund ledger entry plus the operational request and audit entries. The exact amount, reason and per-operator payment-scoped idempotency key are bound at creation. Approval and preparation recheck eligibility and leave that same reservation in place. Rejection or withdrawal before submission cancels the pending reservation. Operations are audited with the authenticated operator and timestamp. An approved or prepared request remains operational and does not represent funds returned to a customer.

The internal execution function is callable only with an explicitly injected test transport and a verified socket-only disposable database. It durably claims the prepared record and records unknown acceptance before calling that transport. Lost responses keep the reservation held and prohibit a retry. Explicit fixture acceptance means pending provider outcome. Verified completion or a verified terminal failure/cancellation comes from the independent synthetic outcome verifier, matched to signed reference evidence. A webhook alone cannot establish amount or disposition. Completion updates payment status and invoice adjustment atomically using the original settlement service. Refunds do not change stock, fulfilment or delivery.

Migration `20261215110000-create-gateway-refund-requests.js` adds the operational ledger linked to the existing refund reservation. It is included in the protected staging migration ledger and refuses rollback after audit history exists. Apply it only in an authorized migration window. Phase 10 still needs the applicable merchant refund authorization contract, dispatch idempotency and response semantics, webhook delivery behavior, and authoritative amount/outcome inquiry. External refund dispatch and refund email are disconnected from this workflow.

### Phase 9.6.7 manual paid-invoice notification retry

In Gateway → Notifications, open **Inspect** for the payment. Viewing requires `payments.view`. Scheduling also requires `payments.update` and explicit confirmation. The panel shows the reason a retry is blocked, the masked checkout recipient, the delivery and lease status, the acceptance reference suffix, and bounded audit history.

The worker uses at most five automatic attempts with exponential backoff. At that limit, a continuously tracked outbox event can receive one additional attempt if every earlier outcome established nonacceptance or a failure before transport handoff. The original payment-keyed event, transport idempotency key, and attempt count are preserved. An exhausted grant stays exhausted even if its sixth attempt fails. The retry schedule and audit commit together. A matching request UUID from the same operator returns the original receipt.

An automatic retry, active lease, interrupted lease, unknown acceptance, transport acceptance, permanent recipient failure, changed or unavailable recipient, missing invoice, or unresolved financial conflict blocks the manual action. Delivery revalidates the settled card payment, final invoice PDF, original recipient, and evidence environment using the same service. A changed email requires review. The workflow does not infer the recipient for historical rows or add refund emails.

Apply migration `20261215120000-add-gateway-notification-manual-retry.js` through the authorized staging migration process before starting code that uses the new columns. Existing rows default to unverified attempt history. Preserve the migration after a grant is issued. Enable no external transport for local development. The staging terminal-recovery router does not expose the notification retry routes.

For Phase 10, authorize and supervise a private worker with an approved environment-specific delivery transport. Keep staging delivery suppressed until an approved test mailbox, sending scope, and transport are separately authorized. Require a durable acceptance ID, documented nonacceptance classifications, and a verified idempotency contract covering the whole replay window before enabling automatic replay of uncertain delivery. Otherwise route uncertain handoffs to manual reconciliation against provider receipts. Adopt monitoring for failed and expired claims and retain audit history without payloads, PDF contents, or complete email addresses.

### Phase 9.6.8 all-age operational queues

Gateway Admin opens Unresolved Payments, Reconciliation, Notifications, and Refund Management in **All-age backlog**. Switch **View** to **Date-filtered history** and apply the filters to see the selected Colombo calendar dates. Direct API callers can request `mode=backlog` or `mode=history`. Omitted mode keeps the previous date-filtered API behaviour. Dates are incompatible with all-age mode. History defaults to the latest 30 Colombo days, with a maximum 93-day range.

The unresolved backlog is one row per online card payment. Outstanding local payment states and unverified failure or cancellation remain visible. Authoritative terminal outcomes and paid or refunded payments are excluded from this queue. A separate material conflict remains in reconciliation even after an operational review is marked complete. Refund evidence cases are visible with their case type, with no new review or financial actions for refund evidence. Notification review includes failures, unknown acceptance, and expired processing claims. Refund backlog includes pending and unknown provider ledger rows. Completed refunds and transport acceptances remain available in history. Historical delivery filtering uses the most recent transport attempt or acceptance, falling back to checkout creation for an event that has never been attempted.

Oldest ordering uses checkout creation with payment ID as tie-breaker. Checkout age is whole elapsed minutes. The age buckets change at 1, 8, 31, and 91 elapsed days. The separate inactivity flag uses the latest attempt creation time, falling back to checkout creation. Aging never mutates payments, orders or reservations. Exact order, payment, or sandbox merchant references can locate records beyond the 5,000-row browsing boundary. Each page is limited to 50 records. The existing attempt, evidence, refund, and reservation indexes support reference and association lookups. Oldest sorting across orders and payments still requires a cross-table sort on broad result sets. Measure the all-age plans against staging data volume before considering an additional index.

The overview's all-age cards use the same queue predicates. Held inventory means that at least one reservation line is still reserved. Recorded unresolved value includes only one-attempt, amount-matched PAYable SDK sandbox payments denominated in LKR. Synthetic, excluded or unclassified values never contribute to that sum. The count of rows excluded from the sum is shown separately. Historical SDK and fixture settled values are separate. Recorded amounts are distinct from collected revenue, provider charges, and bank settlement. Live-only attempts are excluded from the unresolved backlog. Earlier attempts can still be searched by exact sandbox merchant reference. No migration or environment change is required.
