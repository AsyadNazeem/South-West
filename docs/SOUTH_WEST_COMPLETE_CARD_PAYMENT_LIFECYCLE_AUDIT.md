# South West card payment lifecycle audit

## Contents

- [Final execution and compliance](#47-completion-evidence-coverage-and-read-only-compliance)

- [1–4. Scope, revision and evidence](#14-scope-revision-and-evidence)
- [5. Architecture and dependencies](#5-architecture-and-dependencies)
- [6. Availability, environment and routing](#6-availability-environment-and-routing)
- [7–9. Price, registered checkout and guest checkout](#79-price-registered-checkout-and-guest-checkout)
- [10. SDK initiation and uncertain transport](#10-sdk-initiation-and-uncertain-transport)
- [11–13. Success, failure, cancellation and abandonment](#1113-success-failure-cancellation-and-abandonment)
- [14–15. Retry design and state distinctions](#1415-retry-design-and-state-distinctions)
- [16–17. Stock and customer recovery](#1617-stock-and-customer-recovery)
- [18–20. Email, admin notifications and invoices](#1820-email-admin-notifications-and-invoices)
- [21–23. Admin, reports and fulfilment](#2123-admin-reports-and-fulfilment)
- [24. Database and next verification](#24-database-and-next-verification)
- [25. Payment webhook and evidence verification](#25-payment-webhook-and-evidence-verification)
- [26. Payment result and customer experience](#26-payment-result-and-customer-experience)
- [27. My Orders and customer order history](#27-my-orders-and-customer-order-history)
- [28. Administrative reconciliation and recovery](#28-administrative-reconciliation-and-recovery)
- [29. Refunds and post-payment cancellation](#29-refunds-and-post-payment-cancellation)
- [30. Transaction integrity, concurrency and idempotency](#30-transaction-integrity-concurrency-and-idempotency)
- [31. Security and authorization](#31-security-and-authorization)
- [32. Logging, monitoring and operational diagnostics](#32-logging-monitoring-and-operational-diagnostics)
- [33. Background processes and expiration](#33-background-processes-and-expiration)
- [34. Environment compatibility](#34-environment-compatibility)
- [35. Release and deployment safety](#35-release-and-deployment-safety)
- [36. Test evidence and gaps](#36-test-evidence-and-gaps)
- [37. Comprehensive future acceptance test plan](#37-comprehensive-future-acceptance-test-plan)
- [38. Cross-module impact analysis](#38-cross-module-impact-analysis)
- [39. Existing rules and hidden assumptions](#39-existing-rules-and-hidden-assumptions)
- [40. Provider capability and dependencies](#40-provider-capability-and-dependencies)
- [41. Current versus desired business behaviour](#41-current-versus-desired-business-behaviour)
- [42. Recommended future architecture](#42-recommended-future-architecture)
- [43. Prioritized development roadmap and task register](#43-prioritized-development-roadmap-and-task-register)
- [44. Risk register and release blockers](#44-risk-register-and-release-blockers)
- [45. Consolidated lifecycle, decisions and evidence](#45-consolidated-lifecycle-decisions-and-evidence)
- [Appendix A. Pre-audit working tree](#appendix-a-pre-audit-working-tree)
- [fix/payable-payment-lifecycle...origin/fix/payable-payment-lifecycle](#fixpayable-payment-lifecycleoriginfixpayable-payment-lifecycle)
- [Appendix B. Local database evidence](#appendix-b-local-database-evidence)
- [46. Final executive assessment](#46-final-executive-assessment)

**12–13 December 2026, Asia/Colombo · Complete read-only audit**

## 1–4. Scope, revision and evidence

Audited `fix/payable-payment-lifecycle` at committed revision `e72047d` plus its actual unstaged working tree. `3facd0d` introduced the isolated staging SDK gate. `e72047d` preserved SDK checkout and introduced reservation migration 164. Later local changes include SDK/legacy config separation, local-only card quotation, stock and reporting safeguards, terminal recovery behind an injected verifier, and protected migration tooling. These revisions describe repository history. The currently deployed staging revision was outside this audit.

The user's latest manual local PAYable test is evidence of their observed gateway experience. It does not establish callback delivery, approved payment, local settlement, or fulfilment. During this audit, the regular local backend returned HTTP 200 with `{"card":true}` at `127.0.0.1:5001/api/gateway/availability`. Effective local configuration evaluates card quote and checkout as enabled, sandbox settlement as disabled, and live payments as disabled. A process had a loopback listener on port 5002. Port 5174 had no listener in the snapshot and the loopback probe failed, so no fresh browser result was established. No public tunnel or hosted route was called. Local SQL findings come from an identity-verified read-only transaction and are limited to aggregate counts and schema metadata. Source inspection and test inventory are used for the remaining findings. No test suite was executed in this installment. No orders, sessions, refunds, notifications, or DB changes were made.

**Priority findings**

| Priority | Finding |
|---|---|
| Release gate | With sandbox settlement off, valid approved events can be durably acknowledged while the payment, order and invoice remain unpaid. Monitoring must distinguish receipt from settlement. |
| High | Both checkout controllers can send customer order confirmation and admin new-order email at provisional card order creation when mail is enabled. Admin in-app new-order records are created before settlement, including in suppressed-mail environments. |
| High | An initiated card order with an ambiguous outcome can block stock indefinitely. There is no automatic provider finality check or safe retry. Finality-dependent admin recovery exists in code and has no trusted adapter wired in application startup. |
| High | Cart or guest checkout is consumed at provisional creation. Recovery supports status lookup and some pre-initiation recovery, with no general cross-device guest recovery or safe reattempt after an initiated failure. |
| Medium | Successful settlement writes a durable outbox record, but the inspected runtime does not register its delivery worker. Verified-card paid notification and purchase analytics require a separate acceptance check. |
| Medium | Gateway-aware admin and sales views cover different concerns. Operational order and invoice visibility must not be interpreted as payment verification. Reconciliation needs an explicit operator workflow before activation. |

Supporting docs include `PAYABLE_LOCAL_DEVELOPMENT.md`, `PAYABLE_STAGING_SDK.md`, `PAYABLE_PAYMENT_LIFECYCLE_FIX_REPORT.md`, and the untracked acceptance checklist. They were treated as context and cross-checked against source. The pre-audit working-tree inventory is in Appendix A. Preserve the sitemap, unrelated handover/checklist and specifications workbook. No pre-existing file was changed.

## 5. Architecture and dependencies

```mermaid
flowchart LR
  P[Product, variant and method price] --> C[Registered or guest Checkout.vue]
  C --> Q[Server quote and fingerprint]
  Q --> O[Provisional order, payment and draft invoice]
  O --> R[Stock reserved, cart or session consumed]
  R --> A[Locked attempt and merchant reference]
  A --> SDK[PAYable SDK sandbox]
  SDK --> H[Hosted payment page]
  H --> U[Browser return and PaymentResult]
  U --> S[Authorized backend status lookup]
  H --> W[Signed server notification]
  W --> E[Parsed and verified evidence]
  E --> G{Sandbox settlement authorized?}
  G -->|Off now| J[Durable evidence only]
  G -->|On with verified success| T[Atomic settlement]
  T --> I[Stock, movement, invoice, payment and order financial state]
  T --> N[Durable outbox]
  N -. Worker and authorized delivery wiring missing .-> M[Paid confirmation delivery]
  I --> D[Admin workflow and reports]
  E --> X[Reconciliation and operator review]
  X -. Independent provider finality adapter required .-> Y[Audited terminal release]
  Y -. Sequential retry design absent .-> A
```

Entry points include Customer `ProductDetails.vue`, checkout and payment result pages, account orders, the router and API clients. Backend modules include pricing/quote and stock-confirmation services, registered and guest checkout controllers and routes, checkout models, `gatewayRouterFactory`, `gatewayApplicationRoutes`, `gatewayApplicationService`, `gatewayOrchestrationService`, `payableSdkService`, `payableWebhookParser`, signature and evidence services, settlement/reconciliation/lifecycle services, stock and invoice settlement, recovery, refund, outbox, financial guard, order and delivery controllers. Admin dashboard, operations, gateway, reporting and notification views serve different projections of those records. The schema appendix names the actual DB objects and relationships.

## 6. Availability, environment and routing

| Surface | Local development | Staging profile in source | Production |
|---|---|---|---|
| Prices and quotations | Explicit local quote flag, loopback DB identity and development mode allow card quote independently of gateway. Product UI displays backend-supplied prices. | Depends on approved staging SDK gate. | Existing public flow keeps unauthorized card unavailable. |
| Session initiation | Local SDK config, sandbox flags, merchant pair, public approved HTTPS origin, same-origin return, webhook and logo, and email suppression. Current local availability is true. | Exact staging customer/API origins, staging SDK opt-in and database identity. | No approved live SDK route established. |
| Settlement | Separate sandbox gate, database identity and verified evidence. Off in inspected profile. | Separate flag and transaction-bound staging DB identity. Deployed value unverified. | Live acceptance and activation outside audit. |
| Refund and terminal failure | Legacy refund config separate. Trusted finality adapter absent. | Admin gate remains restricted, with a recovery-only route possible through explicit trusted injection. | No production authorization established. |

`npm run dev` loads ignored `Backend/.env.local` before dotenv base configuration. Shell values can override the file. `app.js` configures CORS, loopback binding for local development, and the raw webhook boundary. Vite development uses `/api` and loopback proxy. `gatewayPayment.js` checks preview/build mode and browser origin. Staging build requires explicit SDK opt-in and the pinned staging API. Backend `paymentAvailability.js` separates quotation and actual order authorization. `payableSandboxGate.js`, `payableStagingSdkGate.js` and `payableSandboxSettlementGate.js` are separate gates. `payableConfig.js` separates SDK merchant configuration from legacy Business/refund fields. Reserved staging and production hostnames remain rejected from local initiation. Logo is HTTPS and same-origin; cancel is optional and must match the allowed return. Local and staging can use the same source with separate environments and databases.

Standalone syntax validation is narrower than the full runtime gate. A previous mismatch could result from a stale running process, a different env loader or one of the additional route gates. Historical process state is unavailable, so the actual cause of that incident cannot be assigned. Both checks agree today. `activate-payable-sandbox.sh` references a Cloudflare tunnel and a local forwarder. `payable-sandbox-webhook.cjs` binds 5002, restricts paths/methods/size, serves the logo, forwards raw JSON to backend 5001, and redirects exact GET `/payment-result` to localhost. Return query strings are neither matched nor preserved by that exact path implementation. A listening port does not prove public delivery, domain registration, or the identity of the tunnel endpoint. PAYable documents a publicly reachable callback and a browser return that carries no authoritative outcome. [PAYable SDK documentation](https://github.com/payable/ipg-js#listening-to-payment-notification-data)

## 7–9. Price, registered checkout and guest checkout

| Step | Registered | Guest | Error and data boundary |
|---|---|---|---|
| Select and price | Product variant payload has method-specific offers; product page displays configured card and cash where returned. Cart uses its ordinary cash offer; Buy Now uses a customer checkout session. | Guest cart or Buy Now uses a guest session and variant IDs. | Listings are not a universal card price presentation. SKU pricing and availability are re-read downstream. Missing configured card price is rejected; no surcharge is invented. |
| Identity and address | Customer auth checks bearer session and owning customer. Saved shipping address belongs to customer; billing can be supplied separately. | Guest header token resolves a hashed server session; shipping/contact snapshots and optional separate billing are submitted. | Card details validator expects first and last name, contact and billing address including postcode. SDK applies additional input rules. Errors before checkout commit leave no new order. |
| Quote | `POST /api/customer-checkout/quote`, saved address plus cart or direct token. | `POST /api/guest-checkout/quote`, guest session and explicit district/area. | Both reprice variants, discounts and shipping. Card uses prepaid delivery settings; COD uses delivery-area charges. Quote response supplies total and stock policy, and checkout revalidates the fingerprint. |
| Create provisional order | `POST /api/customer-checkout`, idempotency tied to customer and request content. | `POST /api/guest-checkout`, idempotency tied to guest session and content. | Transaction writes order, lines, address snapshot, payment, draft invoice and reservations. Amount or stock drift can require reconfirmation; failures roll back. |
| Dispatch | Customer gateway route checks ownership, card payment and order. | Guest gateway route requires the consumed session and matching checkout idempotency ownership. | Order already exists if dispatch fails. No automatic replacement charge. |
| Return/recovery | Payment result reads trusted status using checkout context or authenticated order link. My Orders provides a status link. | Scoped guest recovery token can read status only for its bound order. | Original guest session has expiry. Recovery has its own expiry, is stored hashed server-side and depends on retained browser context. No supported universal another-device handoff was found. |

Pricing flows through `customerPricingService`, checkout payment price lookup, promotions/discounts, `prepaidDeliveryPricingService`, shipping weight helpers and quote validation at checkout. Backend address, item, variant, stock, currency and totals are authoritative. Controllers aggregate in numeric calculations and round at money boundaries; SDK and settlement use exact cent representations and compare payment and order totals. Delivery/tax treatment must be verified per branch and configuration, rather than inferred from the product price. Gateway amount comes from the durable payment, never a browser amount. Requote after selection or shipping details change; a future retry must revalidate rather than reuse stale amount blindly. Test sources include customer checkout variant and guest variant/cart regression, gateway application/recovery, and compiled staging SDK browser fixtures.

## 10. SDK initiation and uncertain transport

`gatewayApplicationService` authorizes and reads committed order/address/payment snapshots. `gatewayOrchestrationService` locks the order, checks one eligible pending card payment and absence of an existing attempt, validates SDK payload, creates `session_requested` with a random `SW` reference, then dispatches after commit. That reference is distinct from internal invoice number, provider UID, order ID and transaction ID. SDK amount is an exact two-decimal positive LKR string; payload includes normalized billing and customer details, merchant key, digest, invoice reference, callback URLs and logo. The merchant token signs the request without being sent. Hosted URL accepts only the pinned sandbox host, expected path and one matching UID. The SDK is a repository HTTP implementation. No runtime package-version negotiation was observed.

On a valid `PENDING` response it advances to `awaiting_payment` and returns the hosted URL. Timeout, provider rejection, malformed response or failure to save the post-dispatch state becomes `unknown` when possible. If that write fails, the durable `session_requested` still blocks redispatch. Physical stock is unchanged. A session can exist remotely without the customer receiving its URL. The service refuses a second attempt, rather than retrying automatically. Existing duplicate request and orchestration tests exercise the guard. No session was created during this audit.

## 11–13. Success, failure, cancellation and abandonment

| Event | Current state and consequence |
|---|---|
| Provider approves; browser returns | Browser outcome is untrusted. PaymentResult fetches authorized backend status. Browser return cannot update invoice, stock, payment or order. |
| Valid notification arrives | Raw parser preserves signed numeric lexemes, rejects duplicate keys, and verifies merchant/signature/fields before inserting deduplicated evidence. Invalid signatures or malformed fields do not settle. A gateway acknowledgement concerns accepted evidence, not necessarily paid status. |
| Valid success with settlement off | Evidence remains available for reconciliation/reprocessing. Order remains financially unpaid, payment pending and invoice draft; reservations remain. An earlier acknowledged event may need authorized replay or recovery when settlement is later allowed. |
| Valid success with settlement enabled | Revalidates stored signature and digest under order → payment → attempt → evidence locks. Matches merchant invoice reference, order association, provider IDs, amount, LKR and SDK provenance. Locks invoice and stock, consumes reservation, inserts sale movement and outbox, marks payment paid with reference/date, attempt confirmed, order payment paid, invoice paid with zero balance, and evidence settled in one transaction. Operational order stays pending for approval; fulfilment remains separate. |
| Decline, insufficient funds, invalid/expired card, OTP/3DS or bank rejection | These are provider-side experiences. Source does not map distinct bank reasons to local finality. An authenticated status 2 remains evidence/reconciliation, not authority to release or retry. Browser may show pending or review. Paid invoice, physical deduction and sale movement are absent. |
| Session rejects, times out or loses response | `unknown` or a retained blocking request, provisional order and draft invoice intact. Cart may already be consumed. UI directs the customer to status instead of automatic charge retry. |
| Invalid signature, wrong amount/currency, missing/conflicting reference | Parser or signature gate rejects before persistence where appropriate. Valid signed contradictory evidence remains for reconciliation; missing order and amount/reference conflicts cannot settle. No funds or stock mutation. |
| Database or settlement failure | Managed transactions roll back financial writes, stock moves and outbox together. Deadlock retry is bounded. Evidence can survive a later settlement failure and reconciliation remains necessary. |
| Browser Cancel, Back, tab/browser closure, no connection or ordinary return | No authoritative transition. Retain reservation for initiated or uncertain outcome. No dedicated cancellation callback or live provider status poller was found. A return URL alone cannot establish cancellation. |
| Provider session expiry or explicit cancellation | An attempt enum exists, but no verified provider finality contract or automatic expiration worker was found. Treat as review until independent verification. |
| Admin/customer cancellation | The status controller's financial guard can permit cancellation with no attempt following eligibility checks and release reserved stock. Initiated unresolved card cannot be cancelled through ordinary approval, deletion or fulfilment shortcuts. There is no general initiated card self-cancel/retry control from My Orders. |
| Independently verified terminal failure | Recovery requires authorized admin, trusted adapter, sandbox policy, verified attempt/evidence and locks; releases reservation and marks payment/attempt failed with audit. It does not deduct physical stock or mark invoice paid. Adapter is not wired in the current application. |
| Late success after release or prior terminal state | Reconciliation, no automatic stock deduction, paid invoice or fulfilment. A later settlement must be resolved from provider evidence and authorized handling. |

Paid status propagates through authorized customer status queries, Admin Orders and Payments, invoice reads and applicable reports. Admin approval/delivery is gated rather than executed at settlement. Checkout-time notifications are a gap independent of payment evidence. Source tests cover signature rejection, integrity, duplicate/concurrent settlement, atomic refund boundaries, and late success in disposable DB fixtures. No new provider approval or settlement was independently verified here. PAYable documents code 1 as success and 2 as failure. Its documentation does not establish irreversible status 2, abandonment or expiry semantics. [PAYable notification contract](https://github.com/payable/ipg-js#listening-to-payment-notification-data)

## 14–15. Retry design and state distinctions

Current schema permits attempt history in principle. `blocking_payment_id` is generated and unique by environment for blocking states; merchant reference and scoped provider order/transaction references are unique. Orchestration rejects prior attempts; application status, financial guard and settlement contain single-attempt checks. These rules prevent sequential attempts today. Registered recovery can inspect the existing order and can resume narrowly where the browser context represents a provably unstarted payment. Guest recovery is status-scoped; a browser token is not authority to charge again.

**Proposed, no implementation in this audit**

```mermaid
flowchart LR
  A[Existing provisional order] --> B[Trusted terminal verification]
  B -->|Uncertain| C[Reconciliation and keep hold]
  B -->|Final unsuccessful| D[Release and preserve attempt history]
  D --> E[Authorize owner or narrowly scoped guest]
  E --> F[Reprice, recheck delivery and stock]
  F --> G[Customer accepts changed total]
  G --> H[Lock parent, exclude success or active attempt, reserve]
  H --> I[New attempt and unique merchant reference]
  I --> J[Verified success settles once]
  I --> K[Earlier contradictory success goes to exception queue]
```

Reuse the existing order only with locked retry lineage, durable quote revision, immutable historical amounts, invoice revision rules and one success invariant across attempts. A separate checkout-intent architecture avoids altering provisional order/invoice data but adds identity mapping and migration costs. Guest retry needs an expiring, purpose-scoped recovery proof with a separately designed cross-device handoff, not a bare order number. Late earlier success must freeze further charge/fulfilment and route to human reconciliation, including a separately authorized reversal where supported.

Actual enums and defaults are in Appendix B. Important distinctions: order operational `pending/confirmed` is separate from financial `unpaid/paid` and fulfilment `unfulfilled/fulfilled`; attempt `awaiting_payment/unknown/failed` is separate from payment `pending/failed`; invoice `draft/paid` and reservation `reserved/consumed/released` are independent. `terminal_failure` is a derived API status, not an enum. The generic payment status controller rejects manual provider confirmation. Order/delivery financial gates check attempt/payment provenance and state server-side before operational acceptance.

## 16–17. Stock and customer recovery

Checkout locks stocks and allocates by variant and location. Available units are physical minus reserved. Card creates positive tracked reservation quantities and increments the reserved balance; COD keeps its existing immediate inventory flow. Settlement checks order items, store/variant associations, reserved totals, physical quantities and previous sale movements before consuming and deducting once. Cancellation before initiation and audited terminal failure release reservations without sale movements. Rows remain for audit and uniqueness is by order/stock, so retry must explicitly model new or revised holds instead of erasing history. Stock count, stock edits, movement, deletion and location controls protect reservations; product/import and receipt paths require concurrent deployed-engine verification. Concurrent final-unit purchases serialize on the stock rows but deployment engine behaviour still needs acceptance. Expiry should produce a review queue with age and owner and seek authenticated finality; a blind timer introduces late-charge risk.

The registered cart is consumed or transitioned at the provisional DB commit. The guest session is marked consumed there. The browser clears local checkout/cart/address context when its gateway flow reaches the recorded handoff, before financial success; Buy Now avoids consuming the unrelated main cart. A failed or abandoned session cannot be reconstructed reliably from the original cart. Keep immutable selected line and quote inputs linked to the order and design an idempotent restore/retry with guest recovery TTL, logout/login and cross-device tests. Do not repopulate a cart silently when an earlier charge might still settle.

## 18–20. Email, admin notifications and invoices

| Message or record | Actual trigger and delivery | Gap or proposed behaviour |
|---|---|---|
| New customer order confirmation and admin new-order email | Both checkout controllers call `emailService` after the provisional DB commit when sandbox email suppression permits. Direct calls use settled promises, with no durable retries in these paths. COD attaches invoice where supported; card has unpaid wording and no COD attachment. | Card can receive order confirmation before payment or despite later failure. Send a distinctly named pending message only if useful; emit paid confirmation once after verified commit. |
| Admin in-app new order | `notifyAdmins` is called inside checkout DB transaction for both methods. Email sandbox suppression does not suppress this write. | Differentiate unpaid provisional activity from fulfilment alerts. Alert on actionable reconciliation with deduplication. |
| Paid card notice | Gateway invoice settlement inserts payment-keyed outbox row in the same transaction as financial success. `gatewayPaymentOutbox.deliverNext` implements claims, bounded retry and transport idempotency key. | No runtime paid-card worker registration was located. `paidOrderInvoiceEmailService` separately provides invoice final-email claim logic; do not assume it is called on SDK settlement. Verify transport deduplication when wiring delivery. |
| Approval, processing, dispatch, delivery, cancellation | Order/delivery controllers use status or tracking mail templates and post-commit logic where applicable, gated by mail policy. Delivery and order status transitions are subject to financial guards. Review scheduler and mail worker have separate gates. | Future trigger matrix should retain authorized fulfilment messages, avoid repeating notices on payment retry, and explicitly define refund notices. |
| Failed, cancelled, pending, retry, refund | No general SDK-specific customer message series wired by inspected settlement and recovery paths. | Use in-app status first. Optional final failure or completed refund email only where verified, with deduplication and no card data. |
| Guest and account | Checkout uses the guest contact snapshot and order tracking/receipt paths where applicable. Account verification and reset are separate `emailService` flows. Warranty mail and review invitation/opt-out have separate services and workers. | Keep guest proof scoped and private; minimize snapshots in email, logs and exports. Provider receipt settings are independent of app suppression. |

Inspect `emailService.js`, `orderEmailImageService.js`, `paidOrderInvoiceEmailService.js`, `invoicePdfService.js`, `adminNotificationController.js`, `sandboxEmailGate.js`, review worker and warranty worker for delivery ownership. Templates are assembled in services. No SMS payment flow was identified. Suggest no email merely for initiation, refresh or retry; one paid receipt, actionable terminal failure if useful, approval/tracking/delivery per operational policy, and one verified refund completion notice when supported.

Checkout creates an invoice number and draft invoice before success, using ordered totals, zero paid and full balance. SDK settlement validates invoice association and updates paid and balance atomically. Failed or uncertain outcomes can leave a draft. Customer/admin invoice routes, authenticated or scoped order document access, PDF rendering, and final email claims are separate. Retry is absent and should keep original order/invoice lineage while requiring an explicit revision path for changed totals. Preserve refund adjustments and audit records. Draft visibility must not convey a paid invoice.

## 21–23. Admin, reports and fulfilment

- Admin Orders and Order Details show operational state and customer/guest details. Payments and Invoices expose their own financial statuses and references. Inventory and movements reflect physical/reserved/sale state. Delivery pages control fulfilment; notifications, order history and dashboard are distinct. Gateway admin API and reconciliation views are gated; their existence in source does not make them available to a particular deployment. No general retry history, terminal reason or reservation reconciliation workflow is available end to end.
- Order status and delivery controllers consult `gatewayFinancialGuard` before approval or downstream fulfilment changes. That guard blocks unpaid/unverified card, checks association and verified provenance for staging exceptions, and preserves COD handling. Payment status manual endpoint rejects such changes. Review every import or secondary operational mutation during staging acceptance, including packing-equivalent transitions, assignment, dispatch, completion, warranty and review eligibility.
- `reportService.js`, `salesOrderScope.js`, `productReportService.js` and `dashboardController.js` exclude provisional card orders from the inspected sales projections. `paymentReportService.js` has independent paid-payment, outstanding and refund views. Product/category/brand/variant queries scope order joins. Existing purchase analytics suppress card purchase at provisional creation in Checkout; a verified-settlement browser purchase emit was not established. Validate all exports, averages, margin, delivery/refund treatment and report dates against reconciliation before rollout.

| State | Dashboard/order sales scope | Revenue and reports | Operational visibility |
|---|---|---|---|
| COD pending | Preserved in established order-based rules | Order-based sales use existing policy; paid-payment measures require paid | Visible in normal workflow |
| Card pending, unknown or failed and unpaid | Excluded in inspected scoped projections | No card recognized in paid-payment views; may appear in outstanding/operations | Order, invoice draft, reservation and evidence observable by authorized staff |
| Card paid, operationally pending | Included once by order | Paid-payment reporting also sees paid row; refunds/date-window rules still apply | Approval remains distinct |
| Cancelled or returned | Revenue reports exclude operational cancelled/returned; dashboard count uses its own scope | Refund reports independent; order-based gross sales should not be presented as net realized receipts | Retain history |
| Refunded or partly refunded | Financial scope can include order subject to operational filters | Use refund/payment reports for net treatment; prevent double counting after future retry | Keep invoice/refund and inventory history |

## 24. Database and next verification

Appendix B records actual columns, defaults, nullability, indexes and foreign keys from verified local schema. Migration 164 was recorded. No changes were made. Table roles follow their names and source responsibilities: `orders` is the parent snapshot; `order_items` and addresses are committed with checkout; checkout/carts/idempotency hold pre-order identity and replay boundaries; `payments` and gateway attempts, evidence and reconciliation evolve independently; invoice and adjustments represent financial documents; reservations and stock movements capture allocation and final inventory effects; outbox/notifications/audit preserve side-effect and operator history. Existing unique constraints do not establish provider-level one charge. Service locks, association checks and idempotency enforce the single settled application outcome. Preserve evidence, reservation, refund and invoice history. A production retention policy and archival ownership still need definition. Schema lists physical constraints rather than inferred associations; absent FKs should not be presumed present.

Future verification should use an approved isolated environment and synthetic fixtures only. Required cases include provider routing and notification authentication, gate-off receipt versus gate-on settlement, real hosted success/failure/abandonment, client recovery in fresh browser and guest context, duplicate and concurrent delivery, audit and release, final stock unit allocation, checkout billing and quantity drift, invoice/notification once-only controls, report exports and protected Admin/delivery mutations. Establish authenticated finality and a late-success protocol before retry or timer-driven release. Relevant test families already in the tree include gateway application/routes, pricing/checkout/cart, evidence/settlement/refund and recovery MySQL suites, stock/invoice/outbox, gateway admin, startup/environment and forwarder, front-end gateway/recovery and compiled staging Chrome, and disposable sales/reporting tests. Their presence establishes coverage intent; no test result is attributed to this audit.

## 25. Payment webhook and evidence verification

**Inspected path.** `app.js` preserves raw bytes for POST `/api/gateway/webhooks/payment` through the JSON verifier at Express's 100 KB body boundary. The customer router exposes that POST only when the gateway route is enabled and requires JSON. The normal request middleware and route parser are separate. Express can reject malformed or oversized input before the route reaches its own error handler. `payableWebhookParser.js` works from raw input, rejects duplicate keys and unsupported signed representations, and retains numeric representations needed by signature verification. Signature validation binds merchant key, provider order and transaction, merchant invoice, signed amount/currency and status using the merchant token. It compares the signed checksum in constant time. Non-LKR and malformed references fail the ingest gate. The evidence layer stores an allowlisted subset under a scoped signed-field digest. It does not store the complete request or use unsigned fields as financial authority.

`gatewayApplicationService.ingestWebhook` awaits the evidence write before checking settlement. The route responds HTTP 200 with `{"Status":200}` if that call reports accepted. With settlement enabled and an ordinary reconciliation result, the same acknowledgement is possible. An exception during settlement may instead return 503 even after evidence was committed. The settlement service re-reads evidence under locks, reconstructs the signature and digest, and validates reference, currency, amount, scope, provenance and eligibility against business records. Duplicate ingestion and financial application are separate protections.

| Incoming event | Validation and evidence | Attempt / order / stock | Response and reconciliation |
|---|---|---|---|
| Signed success, gate on, matching eligible records | Stored first, then verified again | Confirmed attempt, paid payment and order financial state, invoice settled, reservation consumed and one sale movement in the settlement transaction | 200 on acceptance and completed path. Operational confirmation remains separate. |
| Signed success, gate off | Stored | No settlement, no order or stock mutation | 200 acknowledges receipt. Retain for authorized replay/recovery. |
| Signed failure, or signed unfamiliar status | Stored when cryptographically valid | No terminal state or stock release inferred from this event alone | 200 if accepted. With settlement enabled the unmapped status is reconciled; with it off only evidence is recorded. |
| Cancel notice | No distinct trusted cancellation contract established | No automatic finality or release | Invalid/malformed input is rejected; otherwise follows signed unknown-status handling. |
| Exact duplicate or already-settled success | Existing digest reused; financial consistency rechecked when enabled | No repeated deduction, invoice payment or outbox write | Accepted duplicate can return 200; conflicting settled state goes to review. |
| Valid signature, wrong amount or unknown merchant invoice | Can persist if input otherwise passes | No matching financial settlement or stock mutation | 200 if ingestion succeeds and reconciliation returns normally; journal reason when settlement is enabled. |
| Wrong currency, invalid signature or missing required signed reference | Fails parser/ingest policy | No new evidence or financial mutation | Route rejection generally 503, with parser and media-type errors handled at their own boundaries. |
| Success after earlier failed/pending notice | Distinct evidence; later success may be valid | Eligible unresolved attempt can settle once; an independently finalized/released attempt enters late-success review | 200 on normal acceptance; do not release inventory from the earlier failure alone. |
| Failure after successful settlement | Distinct evidence if valid | Does not undo settled stock or paid records | 200 if accepted; review inconsistent events. The customer can see review despite a paid ledger. |
| Backend unavailable or storage write fails | No app commitment when unavailable before persistence | No application mutation | No acknowledgement or a failing response. Provider retry/backoff and replay window are unverified. |

The local `payable-sandbox-webhook.cjs` accepts only its fixed payment POST and forwards bounded raw JSON bytes and content type to loopback backend 5001. It does not reserialize signed fields. It denies unexpected paths/methods, fails non-accepted backend acknowledgements, and can translate downstream errors. The staging application uses the same computation and scoped staging identity checks behind public routing; edge reachability, WAF behaviour, encoding and retry behaviour were not tested. Logs observed in source are primarily request path and coarse acceptance/failure signals. There is no proven end-to-end correlation or automated replay. Loss is possible before persistence if the provider never retries, after a storage loss without recoverable backups, or when acknowledged evidence is never reprocessed. A lost acknowledgement after commit should be safe on replay, but verification of provider retry semantics remains an external requirement. No callback was sent during this audit.

## 26. Payment result and customer experience

The page runs one status request on mount and has a manual **Check payment status** button. There is no scheduled polling interval or polling timeout. The in-flight flag disables repeated checks within one page. It reads an optional `orderId` only as a lookup hint and ignores provider success claims in URL parameters. Both ordinary and targeted status lookups still require an authorized principal. The only success mapping requires consistent confirmed, paid attempt/payment/order state. Arrival before callback yields pending or review; arrival after settled callback can show success; customer absence does not stop server-side verification. Multiple tabs can make independent reads. Browser refresh depends on saved context or a valid authenticated order link.

`gatewayPaymentFlow` writes session context before dispatch. For guests it issues and stores an expiring, scoped read-only recovery token in browser persistent storage, then removes the checkout credential from that context. This is same-browser recovery, subject to storage retention and token expiry. An authenticated registered customer can use My Orders after logging back in on another device. A guest has no established cross-device handoff. A local forwarder GET matches exactly `/payment-result`, then redirects to fixed localhost without query parameters; a query-bearing request may miss the route. A forged success parameter cannot supply financial evidence; loss of genuine return context can nevertheless degrade recovery. Browser logs/availability tests were not repeated for this installment.

| Reachable state or message key | Exact current text | Proposed message and action |
|---|---|---|
| Loading | Checking your payment status. | Same. Provide busy state, preserve focus. |
| Confirmed | Your payment has been verified. | “Payment confirmed. Your order is awaiting processing.” Offer View order for an authorized customer or an authorized guest receipt. |
| Awaiting | Your payment has not yet been confirmed. | “We’re waiting for payment confirmation.” Offer check status. |
| Not started | No payment session has been confirmed. | “Payment hasn’t started.” Offer continue only when backend proves no attempt; current button is narrowly registered and context-bound. |
| Review or unknown | Your payment could not be confirmed. Please contact support before making another payment. | “We’re verifying your payment. Please don’t pay again yet.” Offer status refresh and support reference. |
| Failed | Payment failed. Contact support before paying again. | “This payment did not complete.” Offer continue only with independently verified finality and an eligible rechecked order. |
| Cancelled | Payment was cancelled. Contact support before paying again. | Distinguish provider-confirmed cancellation from closing a browser; offer continue only for verified final cancellation. |
| Expired | The payment session expired. Contact support before paying again. | “The payment session expired. We’re checking whether a payment completed.” Continue only after finality. |
| Auth needed | Your payment authorization has expired or is unavailable. Please sign in again if you have an account, or contact support before making another payment. | Sign in or use a scoped guest recovery route. |
| Context missing | Your payment session could not be recovered. Please contact support before attempting another payment. | Offer My Orders or authenticated guest support. |
| Unavailable | Online card payments are currently unavailable. | Offer return or support, with no second charge action. |
| Refunded | Your payment has been refunded. | Show verified full refund and order details. |
| Partially refunded | Part of your payment has been refunded. | Show verified partial refund and order details. |

The backend does not expose a reliable separate “provider approved but awaiting settlement” status for gate-off evidence. Cancellation and expiry messages are display mappings, not proof that a provider workflow sets them. Ordinary context refresh can use a review reason as the displayed state; targeted order lookup maps status without the same reason override. The page has polite live status, wrapping actions, and a responsive-width card. Mobile/assistive-technology behaviour remains source-reviewed only. Completed states offer **Finish and return to store**; there is no dedicated View order action here and no initiated-attempt Retry action.

## 27. My Orders and customer order history

`GET /api/customer-orders` and `GET /api/customer-orders/:orderId` require customer auth and bind the order to a registered owner and online type. List is paginated with default 10 and maximum 50 and sorted newest first with a stable ID tie-breaker. It is an operational history rather than a paid-only list. Detail joins snapshot items/variants, addresses, deliveries and payment summary. These allow much of the historical product, quantity, shipping/contact, charge and discount context to remain available after cart consumption. They do not automatically recreate a cart or fresh quote; a catalog listing can disappear while the order snapshot remains. Guest records do not enter a registered owner's list merely because an email matches.

My Orders displays operational and payment state separately and uses “Awaiting payment” for pending card and “Payment failed” for failed card. A customer can regain the order after reauthentication. There is no general full attempt timeline, financial workflow badge that distinguishes paid-awaiting-approval from every pending/refund state, or Continue Checkout backed by verified terminal retry. An ordinary order status/controller affordance cannot override the financial guard. No new action was tested or implemented.

| Order and payment | Proposed My Orders actions |
|---|---|
| Card order with no attempt | Review original details and continue if checkout/stock validation succeeds; allow authorized cancellation if no charge is possible. |
| Initiated, awaiting, unknown or disputed | Check payment status, show pending/review and support reference. Block a second payment and unsafe cancellation. |
| Independently final failed/cancelled | Continue Checkout once supported, revalidate price/stock/delivery and require confirmation. Retain historical attempt. |
| Paid and operationally pending | View order and receipt where authorized. Display paid alongside awaiting approval. |
| Operationally dispatched/delivered | Track delivery; show supported warranty, review and return actions under existing rules. |
| Refunded or cancelled | View history and verified amounts. A fresh purchase is a separate order, subject to normal checkout. |
| Guest order | Direct scoped recovery only. No automatic registered account attachment. |

A dedicated recovery view would naturally bind revisions and finality to an order; reusing Checkout UI is reasonable only with a recovery-specific controller, explicit ownership and distinct idempotency namespace. Changes to address or delivery change shipping, restrictions and invoice totals. Contact changes update snapshots and may need re-verification. Quantity/product changes require release/reallocation and price checks; promo changes require eligibility recalculation. Freeze historical payment requests and evidence. Persist a new quoted revision, require reconfirmation and tie it to the new attempt before any dispatch. Card-to-COD conversion is a separate policy choice: only after verified finality, no prior success and a locked revision that recalculates COD fees/prices, prevents double inventory impact and prevents old callbacks from silently settling a converted order. A replacement order linked to the original may be safer if invoice revision or fulfilment semantics cannot be preserved.

## 28. Administrative reconciliation and recovery

`gatewayReconciliationService`, evidence/attempt tables and gateway admin projections provide a durable queue, reason codes and scoped read access when routes are enabled. Admin routes require authentication and payment view permission. Write recovery is additionally protected by payment update permission, eligibility gates and audit records. The stored-success recovery mechanism reuses settlement protections. It cannot establish unknown externally approved payments without signed evidence. Terminal release requires an injected independent finality verifier, active sandbox authorization, matching signed failure evidence and an authorized operator. No production adapter or authenticated PAYable status-inquiry client/scheduler was found in the current wiring. An SDK payload status-return URL is not an operator status inquiry. A mock verifier is not provider integration.

| Case | Safe supported handling and gap |
|---|---|
| PAYable succeeded, app unpaid | Locate approved signed evidence; use gated reprocessing or authentic redelivery if available. A dashboard screenshot or manual mark-paid action does not satisfy gateway verification. |
| Decline/cancel/expiry with held stock | Preserve reservation and independently verify finality. Terminal recovery endpoint remains unavailable without trusted adapter. |
| Session created but not stored | Preserve original blocking attempt, correlate provider merchant reference, verify externally. Avoid redispatch. |
| Missing callback, amount/currency or transaction conflict | Preserve raw signed evidence subset/digest and reason, compare independent provider and business records. Resolve through auditable operation or controlled escalation. |
| Late or duplicate success, cancelled order, previously released stock, newer attempt | Hold further settlement and fulfilment. Identify all provider transactions, resolve which funds were received, and use an approved refund/exception workflow where appropriate. |
| Manual release or approval | Ordinary unpaid cancellation is supported only under financial guard eligibility. No general route lets an unauthorized operator release held stock or mark an unverified card payment paid. Inventory adjustment controls enforce active reservation floors. |

Proposed operator workflow: triage queue by age/reason, bind a case to order/payment/attempt/evidence, collect independent authenticated provider proof outside browser status, require a second reviewer for mismatched amount, manual terminal decisions or refund exceptions, then run a narrowly scoped idempotent operation with actor, time, evidence digest, before/after state and outcome. Keep case and audit records for later review. No recovery action was performed.

## 29. Refunds and post-payment cancellation

`gatewayRefundService` reserves and records legacy refund evidence; `gatewayRefundSettlementService` verifies scope, provider outcome and evidence, and `gatewayInvoiceSettlement` maintains adjustments. Reservation locks eligible confirmed attempt, payment, order and related refunds; sums completed and unresolved reservations to constrain available amount. Reusing the same refund reference is idempotent only if associated data match. Scoped provider refund reference constraints and settlement checks address duplicate application. Refund signatures do not authenticate every business field; amount/status require independent trusted verification at settlement. Separate legacy Business credentials and refund callback configuration apply. SDK-only checkout deliberately lacks refund capability. No general approved runtime dispatch/public refund callback path was confirmed on local or staging.

| Situation | Current control and proposed handling |
|---|---|
| Unpaid, no initiated attempt | Authorized operational cancellation can release tracked reservation. No provider refund owed. |
| Unresolved initiated payment | Financial guard blocks ordinary cancellation/release. Independently establish finality or settle/handle a verified success first. |
| Paid order cancellation | Financial guard requires verified full reversal where applicable; partial refund alone cannot safely stand in for cancellation. No unverified admin workaround. |
| Full/partial refund | Reserve against remaining refundable amount, require approved provider outcome, update payment/order financial state and invoice adjustments transactionally. Keep original sale and refund as separate financial records. |
| Delivered return | Use return process, inspection and explicit warehouse disposition. Restock at physical receipt and eligibility, never from requesting a refund. |

Existing refund data does not imply customer refund emails, admin notifications or hosted provider dispatch are operational. Track refund completion separately and send once only after verified durable success in authorized environments. Report gross and net/refund values explicitly and retain financial/audit references. No refund or financial record was changed.

## 30. Transaction integrity, concurrency and idempotency

“Constraint” below means database-enforced. Competing transitions otherwise depend on application locks and consistent route use. Isolation is transaction-specific; status reads use a consistent snapshot where configured and financial mutations rely on row locks. Source test families include Checkout/idempotency, `gatewayOrchestration`, `gatewaySettlement`, `gatewayDeliveryProtection`, `gatewayFinancialGuard`, `gatewayPaymentOutbox`, `gatewayRefund`, and disposable MySQL variants. Coverage listed is source-based. No test reruns in this installment.

| Race or crash | Control and current expected result | Coverage / remaining protection |
|---|---|---|
| 1. Double Proceed | Browser in-flight guard, checkout idempotency, order/payment/attempt locks and unique blocking attempt. Provider request occurs after durable reservation. | Orchestration/checkout tests. One local dispatch per accepted blocking attempt; remote exactly-once cannot be inferred from HTTP. |
| 2. Two checkout tabs | Reused key with same fingerprint replays; changed fingerprint conflicts. Cart or guest session consumed under lock. Different keys do not prove same business intent. | Test both same and different keys in live-equivalent environment, including direct purchase. |
| 3. Last stock unit | Checkout locks stock rows and checks available balance, including reserve. | Disposable stock cases; add deployed-engine concurrent final-unit scenario. |
| 4. Identical simultaneous success | Evidence digest uniqueness plus order/payment/attempt/evidence serialization; settled state short-circuits. | Disposable duplicate/concurrent success coverage. |
| 5. Success versus failure | Separate evidence; success may win; unresolved failure does not release. Conflict retained. | Verify both arrival orders with status, invoice and inventory assertions. |
| 6. Admin cancel versus success | Financial guard and settlement serialize on order and related financial rows. Cancel-before-attempt is distinct from initiated state. | Guard tests; hosted boundary and lock-order race still required. |
| 7. Terminal release versus success | Shared order/payment locks, evidence checks, signed success check and audited state transition. Late success journals review. | Disposable recovery/late-success cases. Trusted adapter missing. |
| 8. Retry while prior attempt uncertain | Current route blocks a second attempt. | No sequential-retry implementation. Require lock and active-attempt/single-settlement invariants before introducing it. |
| 9. Stock adjustment versus checkout | Stock row locks and reservation floors; reservations use tracked stock/location ordering. | Inventory and settlement tests. Audit all direct writers and test concurrency on MariaDB. |
| 10. Location disabled during settlement | Location changes look for held stock; settlement checks locked allocation/stock associations. | Rehearse exact checkout, location and settlement lock order on deployed engine. |
| 11. Invoice modified while settling | Invoice locked and validated inside settlement. | Test every Admin invoice mutation via real route and verify stale changes cannot overwrite paid balances. |
| 12. Refund while reconciliation | Legacy refund reservation requires compatible paid/confirmed state under financial locks; unresolved amounts count against cap. | Disposable refund tests; no approved live refund workflow. |
| 13. Duplicate outbox claim | Payment-key uniqueness, transaction claim token, bounded retry and lease protect workers; external delivery dedupe requires transport cooperation. | Outbox tests; runtime worker not wired. Crash after send before mark can duplicate without provider idempotency. |
| 14. Crash after provider session created | Blocking attempt committed before dispatch; remains requested or unknown and requires reconciliation. | Orchestration failure fixtures; recover using authoritative provider references. |
| 15. Crash after callback arrival | Before evidence commit, depends on provider redelivery. After commit, durable evidence survives. | Verify provider retry, delivery alerting and replay operation. |
| 16. Crash after settlement before ACK | Replay digest and locked settled-state checks prevent repeat stock/invoice/outbox writes. | Disposable duplicate cases; test real transport retries when authorized. |
| 17. Crash after settlement before email | Outbox row committed with settlement; downstream delivery needs a registered worker and transport idempotency. | Durable row verified in disposable tests; no paid email delivery assurance. |

DB constraints cover scoped evidence dedupe, unique merchant/provider references, active attempt uniqueness, reservation identity and payment outbox uniqueness. Service logic covers one accepted order per eligible submission, guarded transition, consistent amount/stock checks and atomic applied success. There is no general database constraint proving one invoice row per order, exactly one physical shipment, one remote provider charge, or one external notification. Paid financial settlement and physical fulfilment are different domains. For crash verification capture state snapshots before and after provider uncertainty, compare database and provider references, and avoid automatic redispatch.

## 31. Security and authorization

| Surface | Current control | Residual concern / mitigation |
|---|---|---|
| Registered ownership and ID tampering | Authenticated customer and owner predicates on order/status/session paths; bounded decimal IDs and scoped lookups. Client orderId is a locator. | Retest mismatched owner for detail, document, cancel, status, session and proposed retry in isolated release acceptance. |
| Guest token | Random credential, hashed at rest, expiry, order binding and separate recovery scope. Browser persistent context can retain the read-only recovery credential. | XSS, shared browser and stolen token remain risks. Exact revocation operations differ by token family; do not assume universal manual guest revoke or cross-device flow. Keep tokens out of URLs, logs, analytics and support exports where possible. |
| Admin/payment operator | Bearer auth and payment permissions, sandbox gates, financial guard and audit. Manual verification and release cannot be bypassed by frontend controls. Legacy refund configuration is independent. | Revalidate actual role grants, endpoint permission checks and audit access. Use additional approval for conflict resolution/refund exceptions. |
| Webhook authenticity and abuse | POST JSON, bounded body, raw preservation, constrained parser, signature and scoped dedupe. The customer auth token is not the webhook credential. | Protect public edge against volumetric abuse; confirm proxy/IP behaviour and request metadata redaction. An HTTP 200 is not paid status. |
| Request tampering and replay | Server pricing, quote binding, stock locks, idempotency and middleware limits. State mutations use trusted DB records. Signed evidence, reference and amount verification precede settlement. | Test stale quote, changed payment method, ID guessing, token expiry and concurrent replay. No intrusive request was attempted. |
| CORS/CSRF | Origin restrictions and explicit bearer/guest headers for observed checkout flows. Webhook relies on signature rather than browser origin. | Review any cookie-authenticated mutation separately; CORS is not authorization or a complete CSRF control. |
| SQL, XSS and redirects | Common queries are ORM or parameter-bound; report scopes use fixed aliases. Vue interpolates text and hosted redirect validates fixed sandbox origin/path and single UID. Forwarder uses fixed loopback destination. | No exhaustive SQL injection, DOM XSS or SSRF penetration test was performed. Review rendered HTML, URL-bearing fields, promotions and other clients separately. Keep callbacks approved and avoid arbitrary proxies. |
| Secrets and card data | Server-side merchant token for verification; allowlisted evidence; provider handles card input. Local env ignored and private; frontend build flags are non-secret. | Limit access to signed evidence and request logs. Do not record card number, CVV or OTP. This is a hosted architecture assessment, with no formal PCI DSS claim. |
| Local tunnel | Inspected forwarder exposes exact GET return and logo and POST payment webhook; remaining paths are denied. It forwards to fixed loopback backend route and does not publish DB or full API via that path. | A Quick Tunnel exposes that listener publicly, URL lifetime and edge policy can change, and a wrong target could expose more. Actual tunnel target/hostname and external reachability were not probed. Pin routes, confirm the target and terminate when finished. |
| Staging privacy | Earlier material reports copied data; current public accessibility, auth policy and data contents were not inspected. | Use synthetic/sanitized staging data, private operator/customer access, narrow signed callback exception and approved retention. Do not infer privacy from endpoint naming or reuse production secrets. |

The reviewed controls prevent ordinary cross-account payment status and forged browser success when configured correctly. Current initiated retries are blocked. Admin cannot use normal order actions to bypass unpaid fulfilment gates. These are source-level findings, not penetration-test guarantees. Confirm edge exposure and policy per deployment with non-destructive verification.

## 32. Logging, monitoring and operational diagnostics

Section 31 covers the repeated security requirements. This installment adds the operational review. No hosted logs were read and no worker or monitoring configuration was started or changed.

| Surface | Present evidence and limits |
|---|---|
| Startup and API | app.js logs DB startup, staging identity decisions, mail suppression and method/path. It does not provide a payment-wide trace. Non-staging startup can log an error message. |
| Initiation and UI | SDK transport failures are categorized in code; orchestration can collapse them into invalid response or review. UI deliberately presents a safe configuration or review message. Provider refusal, network failure and a session created but response lost may be hard to tell apart from logs alone. |
| Edge and forwarder | The local forwarder logs readiness, endpoint and accepted forwarding. The audit has no Cloudflare log retention or hosting log evidence. |
| Webhook and verification | Signature/parse failures and evidence or settlement exceptions can share a generic 503. SQL logging is disabled on inspected evidence and settlement queries. Durable evidence and reconciliation contain more diagnostic information than the acknowledgement. |
| Settlement, inventory and invoices | Related rows and reason codes distinguish amount mismatches, inconsistent references and several lifecycle conflicts. Unexpected transaction failures do not consistently identify a phase in operator-facing output. |
| Email, workers and admin | Invoice mail, review and warranty services count attempts or delivery outcomes. Admin recovery records actor and evidence reference. Payment outbox has lease/attempt state, but no registered paid-card sender was found. Legacy controller error objects merit a log-redaction review. |

Propose a checkout correlation ID with restricted lookup of order ID/number, payment ID, attempt ID, provider invoice and transaction references, evidence ID/digest, reservation ID, invoice ID, outbox key and reconciliation case ID. Put internal or keyed-hash IDs in centralized logs and restrict exact references to authorized views. Use separate events for initiation refused, response uncertain, callback received/rejected, evidence committed, settlement skipped/committed/rolled back and notification delivered. Never log raw callback bodies, merchant secrets, bearer or guest recovery tokens, provider URLs containing tokens, addresses, or personal contact data.

| Proposed alert | Measure |
|---|---|
| Repeated initiation failures | Environment-scoped count/ratio by invalid configuration, provider refusal, network error, timeout and unknown dispatch result. |
| Webhook processing failures | Rejected payloads, persistence errors, 5xx rates and silence or lag relative to initiated payments. |
| Extended verification and unresolved stock | Counts and oldest age by stage and location; open an operator case and preserve holds. |
| Settlement failure, amount mismatch or duplicate provider transaction | Rollback/deadlock rate, separate invoice/stock/amount/reference conflicts, and distinct conflicting transactions versus legitimate repeats. |
| Reconciliation backlog and notification failures | Queue depth, oldest case, overdue action, outbox retries, terminal failures, and undelivered age. |

## 33. Background processes and expiration

| Process | Trigger, restrictions, writes and external effects | Protection and gap |
|---|---|---|
| Gateway settlement and reconciliation | Webhook request and gated administrator recovery; writes evidence, payment and stock state or case reason. No authenticated scheduled PAYable inquiry located. | Order locks and dedupe; unresolved evidence needs operator ownership. |
| Payment/session/reservation aging | Expiry checks on request; no verified finality-aware release job or automatic payment expiration scheduler found. | Expired browser credentials can block access to a still-valid financial outcome. No timer-based release is safe solely on age. |
| Cart, guest and recovery cleanup | Checkout consumes cart/session in request transactions. No scheduled purge with payment-aware retention found in repository. | Hosted cron and DB event inventory unknown; preserve evidence and recovery linkage before any cleanup. |
| Payment outbox and final invoice email | gatewayPaymentOutbox.js provides a consumer function; paidOrderInvoiceEmailService.js has on-demand claim/delivery state. No scheduled SDK paid-mail sender identified. | Lease/claim and bounded retry; external transport dedupe still required when wired. |
| Review email | Backend/scripts/review-email.js runs at startup and default five-minute cadence only with both review flags; standalone staging blocked and app sandbox suppression skips worker startup. Can deliver authorized review emails and update invitations. | Claim/drain handling; verify fulfilment/payment review eligibility in release environment. |
| Warranty mail | Backend/scripts/warranty-mail.js polls every 60 seconds or runs a standalone drain. Staging standalone blocked. Affects warranty queue and sends authorized mail. | Row locks, per-process overlap guard, lease/backoff and bounded retries. |
| Warranty video and merchant sync | Separate warranty-video-worker.js and merchant-sync.js entrypoints. External video or catalogue services depend on configuration. Repository does not establish deployed cadence. | No direct payment mutations identified; verify hosting schedules and disable unrelated staging workers. |
| Delivery, notification and reporting | Request-driven controller side effects and queries. No scheduled payment reporting or delivery completion worker identified. | Verify that every writer uses financial guard and that reports remain independent of email delivery. |

Actual production/staging cron and database event schedules were outside this read-only audit. Future expiry handling should open an aged case and require authenticated finality and a late-success policy. Preserve immutable evidence, refunds and holds while unresolved.

## 34. Environment compatibility

Intentional fixed boundaries include loopback service/forwarder addresses, reserved staging/production hosts, staging DB and filesystem identity, and pinned provider hosts. The local fixed return destination is mode-specific and should not be assumed correct for another port or host. Temporary tunnel hosts belong in ignored private configuration. Both local override files match Git ignore rules. Only the code and reviewed placeholders belong in a release diff; a forced add or copying secrets elsewhere can bypass ignore rules.

Local startup loads the dev dotenv overlay, loopback Vite proxy and independent local quote flag. Staging uses approved build flags, a pinned staging API/return/webhook and database/filesystem/startup/email safeguards. These profiles work from shared source with separate configuration. Mixing local and staging callback URLs, credentials, build modes or storage roots can disable readiness or fail startup. No staging or production server was contacted.

| Feature | Local | Staging | Production |
|---|---|---|---|
| Card visibility, price and registered/guest quotation | Verified working in prior local browser/API evidence | Implemented but not runtime verified | Implemented but disabled for unauthorized card |
| Registered/guest provisional checkout and stock holds | Implemented but not runtime verified under actual paid provider flow in audit | Implemented but not runtime verified | Implemented but disabled for card |
| Initiation and hosted redirect | Verified working as reported by requester; no fresh provider session here | Implemented but not runtime verified | Implemented but disabled for live SDK |
| Return and webhook | Partially implemented; local forwarder and same-browser recovery, public delivery unverified | Unknown due to insufficient deployment evidence | Unknown due to insufficient evidence |
| Signed evidence | Implemented but not runtime verified during audit | Implemented but not runtime verified | Implemented but disabled on inspected card SDK route |
| Settlement | Implemented but disabled in inspected local profile | Unknown due to insufficient deployment evidence | Implemented but disabled for live SDK |
| Failed/cancelled recovery | Blocked by external finality dependency | Blocked by external finality dependency | Blocked by external finality dependency |
| Sequential retry | Not implemented | Not implemented | Not implemented |
| Customer email and admin notifications | Partially implemented; local email suppression applies and paid outbox worker is unwired | Customer emails implemented but disabled by staging policy; admin records implemented but not runtime verified | Partially implemented; actual paid-card operations unknown |
| Reporting | Implemented but not runtime verified with actual settled card payment | Implemented but not runtime verified | Unknown due to insufficient deployment evidence |
| Refund and reconciliation | Partially implemented; separate legacy refund and missing finality adapter | Partially implemented; SDK refund disabled and deployed operator access unverified | Unknown due to insufficient evidence |

## 35. Release and deployment safety

Branch fix/payable-payment-lifecycle at e72047d. The local remote-tracking integration branch is at 3facd0d, which is not a statement about the deployed SHA. The current diff covers local and staging gates, checkout and availability, SDK/refund configuration split, signed evidence and settlement, reservation and inventory protection, recovery, admin and sales reporting, UI/build fixtures and migration tooling. Appendix A records the original paths. Preserve the unrelated sitemap, workbook and other local documents. Keep environment values, secret files, tunnel artifacts, logs, screenshots with customer data and generated builds out of commits.

Reservation migration 164 and preceding gateway/evidence/invoice/audit migrations are prerequisites. A frontend-only rollout can advertise unsupported methods/recovery; a backend-only rollout can produce provisional orders the old client cannot interpret. Coordinate the backend, appropriate DB migration preflight and customer/admin assets, with a plan for mixed versions during release. Verify protected receipt and status contracts before opening card checkout.

No tracked GitHub workflows exist on this branch. The tracked .cpanel.yml exits before publishing. Other remote-tracking CI branches exist. External GitHub Apps, host pulls and off-repo CI/cron remain unverified; a future push must not be assumed deployment-free. Future sequence: select reviewed SHA and file manifest; take private backups; verify isolated database and inspect ledger/schema; rehearse with matching MariaDB; deploy compatible backend and verified builds with flags off; verify HTTPS, privacy, routing and workers; open an approved synthetic sandbox window. Rollback should disable new sessions first, preserve evidence, reconcile outstanding holds and restore coordinated code, configuration and assets. Do not drop reservation tables that retain history. No Git mutation or deployment was executed.

## 36. Test evidence and gaps

The source inventory below classifies dependencies and declared scenarios. It does not certify isolation or claim a pass merely from file presence. A previous chat result on 12 December 2026 at base e72047d plus the then-current SDK configuration diff reported 800 backend and 138 disposable MySQL passes. It is historical evidence for that snapshot. This audit executed no test suites; no external provider, notifications or active DB test writes were authorized. Requester-reported local redirection and prior local checkout fixture outcomes are distinct from genuine hosted settlement and actual staging acceptance.

| Area | Repository evidence | Remaining gap |
|---|---|---|
| Checkout/COD, card prices and stock | Unit fixtures, checkout/cart and compiled browser cases | Approved real hosted navigation, mobile, repricing and final-unit race on deployed engine. |
| Signatures and guest/auth | Evidence, parser, route authorization, recovery, isolation fixtures | Real provider callback/redelivery and cross-device guest recovery. |
| Settlement and late success | Disposable atomic success/duplicates, refund and terminal-release conflict cases | Verified provider success with separate authorization, real finality adapter and hosted MariaDB. |
| Failure, abandonment and retry | Unknown-response and blocked redispatch, stock-release guard | Controlled expiry, safe sequential retry, earlier attempt late success. |
| Reporting, invoice and notifications | Disposable reporting, invoice and outbox fixtures | Authorized once-only transport, provisional-preconfirmation message policy, full export acceptance. |
| Security/environment | Startup, staging isolation, forwarder and admin permission tests | Hosting edge, cron, log/retention and independent security review. |

## 37. Comprehensive future acceptance test plan

**Planned only.** Use synthetic customers, stock and provider fixtures. Run each applicable case for registered and guest checkout unless the title explicitly identifies one principal. The plan grants no authority to initiate a payment, enable settlement, change a database or deliver external notifications. For genuine sandbox scenarios obtain separate approval, verify the merchant/callback and isolated database and capture only redacted references. For race, corruption and failure injection use disposable SQL and mocked provider/notification transports.

Each numbered case below inherits the relevant execution and assertion profile. Record the fixture values, before/after snapshots, exact HTTP status/category, browser actions and relevant event IDs in the run log. Record an unmet prerequisite as blocked and an unimplemented feature as a gap. Do not mark planned cases passed.

| Profile | Requirement, preconditions, environment and data | Steps and expected results across application and records |
|---|---|---|
| S · successful | Isolated sandbox or disposable fixture; known prices, eligible SKU and address, authorized signed success, matching amount and stock holds. High priority. | Capture quote and provisional snapshots, deliver verified success in named order relative to browser action, then inspect UI/HTTP and DB. Accepted callback 200 after durable evidence; gate-on applies once. Attempt confirmed, payment/order financial paid, operational order pending approval, invoice paid, holds consumed, physical stock down by exact ordered units, one movement per allocation and one outbox record. Browser shows success only after backend confirmation. Admin sees paid and may approve; reports recognize one sale. Authorized notification acceptance requires one paid receipt and audit/trace of delivery. |
| F · failure | Disposable fixture for malformed/unavailable cases; sanctioned synthetic provider cases only with approval. High. | Submit/return/replay/inject the named event. No paid UI, normal fulfilment, paid invoice, physical deduction, recognized sale or success email. Expect explicit validation rejection, unavailable/review, or accepted evidence per §25. Unknown outcomes retain stock and block further charge; only authenticated finality may cause failed state and release with audit. Admin must see the reason or uncertainty. |
| C · cancel/abandon | Isolated guest/customer contexts and clock or provider simulation. High. | Capture attempt and reservation, perform named abandonment/cancel action, refresh or send evidence as specified. Browser actions and time alone retain holds and show pending/review. Verified final cancellation alone allows controlled release, unpaid order and invoice, unchanged physical stock and an audit reason. Late success after release goes to review and does not auto-fulfil. |
| R · retry | Future capability; requires authenticated finality, late-success policy and multi-attempt implementation. Disposable for race tests. High. | Establish prior final outcome and ownership, reload original order, revalidate price/address/stock/delivery, reconfirm changed quote, then dispatch exactly one new unique reference. For unresolved/paid/unauthorized cases expect rejection and no new hold or attempt. Preserve history and one financial success, invoice lineage, deduction, sale and receipt. Reflect progress in customer and admin views and audit both decisions. |
| I · inventory | Disposable real SQL, before/after balances, two connections for races. Critical. | Perform named checkout, stock edit or payment transition while measuring rows and quantities. Assert HTTP policy, corresponding order/payment/invoice transition and correct hold; no negative/duplicate physical effect. Inject failure to prove atomic rollback; incompatible stock mutation fails closed. Customer sees retriable inventory error or review, Admin sees held and physical quantities; financial reports and emails unchanged absent settlement. |
| N · notifications | Fake transport and durable outbox; staging suppression always on. High. | Trigger named lifecycle event, inspect API and UI state, queue/audit/transport counters after commit and replay. Paid state and stock must survive notification transport failure; no false success notice for pending/failure/cancel, one successful business event, bounded retries and dedupe. COD and authorized operational notices follow their existing policy. |
| A · admin | Seed permitted and denied operator roles, unpaid/paid/terminal orders. Critical. | Open operational and financial views, exercise named action with both roles where relevant. Denied mutations return authorization/conflict and leave all snapshots unchanged. Approved actions preserve separate financial and operational states, stock and invoice controls; audit actor, reason and result. Customer history, notices and reports reflect committed outcome only. |
| D · documents and reporting | Synthetic paid/unpaid/failed/cancelled/COD orders, duplicate evidence and exports. High. | Compare API/list/export/PDF and customer/admin summaries with ledger and exact cents. Only recognized orders contribute card sales once; outstanding/pending remain unpaid, correct invoice lineage and refund classification. Reporting is read-only, does not alter inventory/notifications, and access follows authorization. |
| Q · security | Disposable isolated target, no real secrets, synthetic role/token/path/environment fixtures. Critical. | Attempt the named invalid input via the normal entry point. Require denial or safe dedupe with sanitized body and no unrelated disclosure, new attempt, paid flag, stock movement, invoice, mail or revenue. Confirm allowed control case separately. Audit privileged decisions and verify secrets/redaction without logging credentials. |
| E · environment | Separate approved local/staging test profiles and databases; production live remains off. Critical. | Verify isolation, build and endpoint policy, listener/callback scope, exact runtime route, email and COD controls. Compare financial/stock/outbox snapshots before and after; any authorized settlement follows S, final recovery follows F/C, other probes must not write finance. No cross-environment callback, session or data access. |

**Coverage and evidence per case.** Each row identifies its profile, which supplies expected customer/admin/API/order/payment/attempt/invoice/hold/physical/email/notification/report/audit outcomes, fixture class and priority. Existing automated coverage and required additions are mapped by profile below. Run-manual evidence should include redacted UI observations, response code and cross-module snapshot delta. Record exact fixture inputs and dependency status with each ID.

| Profile | Existing automated family | Additional automation / manual or external verification |
|---|---|---|
| S, F, C | Gateway application, parser, evidence, orchestration, settlement, delivery guard and browser fixtures | Combined notification/report assertions; approved provider decline/cancel and replay/late delivery; full browser lifecycle. |
| R | Guards, ownership and recovery tests only | Implement finality and sequential retry first, then add requote, crash, race, lineage and guest authorization tests. |
| I | Checkout variant, inventory controller, disposable settlement and recovery | Final-unit, transfer/deactivation overlap and injected rollback on deployed engine. |
| N | Invoice/outbox/email, staging isolation and notification tests | Wire approved worker and idempotent transport; verify exact event-to-template rules using a mailbox fixture. |
| A, D | Gateway admin/financial guard, delivery, invoices, disposable sales | Full role matrix, product/report/export reconciliation and approved fulfilment sequence. |
| Q, E | Router, startup, sandbox identity, staging build and webhook forwarder | Authorized topology check, secret scanning, browser/tunnel and configuration drift acceptance; no intrusive production testing. |

### 37.1. Successful payment scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-S-01 | S | Registered customer successful card payment. |
| SW-S-02 | S | Guest customer successful card payment. |
| SW-S-03 | S | Successful payment with multiple products. |
| SW-S-04 | S | Successful payment with product variants. |
| SW-S-05 | S | Successful payment with multiple quantities. |
| SW-S-06 | S | Successful payment with discounts. |
| SW-S-07 | S | Successful payment with delivery charges. |
| SW-S-08 | S | Successful payment with free delivery, where applicable. |
| SW-S-09 | S | Successful payment followed by browser refresh. |
| SW-S-10 | S | Successful payment followed by duplicate webhook delivery. |
| SW-S-11 | S | Successful payment where the browser returns before the webhook. |
| SW-S-12 | S | Successful payment where the webhook arrives before the browser returns. |
| SW-S-13 | S | Successful payment where the customer never returns to the website. |
| SW-S-14 | S | Successful payment followed by customer logout and login. |
| SW-S-15 | S | Successful payment reflected correctly in My Orders. |
| SW-S-16 | S | Successful payment reflected as paid in the backend order record. |
| SW-S-17 | S | Successful payment reflected as paid in the associated payment record. |
| SW-S-18 | S | Successful payment reflected correctly in the admin dashboard. |
| SW-S-19 | S | Successful payment followed by administrative order approval. |
| SW-S-20 | S | Successful payment followed by dispatch and delivery. |
| SW-S-21 | S | Successful payment with correct invoice generation. |
| SW-S-22 | S | Successful payment with exactly one physical stock deduction. |
| SW-S-23 | S | Successful payment with exactly one appropriate confirmation email. |
| SW-S-24 | S | Successful payment included correctly in online sales reports. |

### 37.2. Failed payment scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-F-01 | F | Definitively declined card. |
| SW-F-02 | F | Insufficient funds. |
| SW-F-03 | F | Invalid card details. |
| SW-F-04 | F | Expired card. |
| SW-F-05 | F | Incorrect OTP. |
| SW-F-06 | F | Failed 3D Secure authentication. |
| SW-F-07 | F | Bank rejection. |
| SW-F-08 | F | Provider rejection. |
| SW-F-09 | F | Invalid payment request. |
| SW-F-10 | F | Provider timeout. |
| SW-F-11 | F | Network interruption. |
| SW-F-12 | F | Unexpected provider response. |
| SW-F-13 | F | Failed settlement. |
| SW-F-14 | F | Invalid webhook signature. |
| SW-F-15 | F | Payment amount mismatch. |
| SW-F-16 | F | Currency mismatch. |
| SW-F-17 | F | Missing transaction reference. |
| SW-F-18 | F | Database transaction rollback. |
| SW-F-19 | F | Failed payment followed by browser refresh. |
| SW-F-20 | F | Failed payment followed by customer logout and login. |
| SW-F-21 | F | Failed payment displayed correctly in My Orders. |
| SW-F-22 | F | Failed payment displayed correctly in Admin Orders. |
| SW-F-23 | F | Failed payment displayed correctly in Admin Payments. |
| SW-F-24 | F | Definitively failed payment releasing reserved stock. |
| SW-F-25 | F | Failed payment leaving physical stock unchanged. |
| SW-F-26 | F | Failed payment excluded from recognized sales. |
| SW-F-27 | F | Failed payment not triggering a successful order confirmation email. |
| SW-F-28 | F | Failed payment not becoming eligible for delivery or fulfilment. |

### 37.3. Cancelled and abandoned payment scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-C-01 | C | Customer cancels the hosted payment. |
| SW-C-02 | C | Customer presses the browser Back button. |
| SW-C-03 | C | Customer closes the payment tab. |
| SW-C-04 | C | Customer closes the browser. |
| SW-C-05 | C | Customer loses internet connectivity. |
| SW-C-06 | C | Customer returns without completing payment. |
| SW-C-07 | C | Payment session expires. |
| SW-C-08 | C | Provider confirms definitive cancellation. |
| SW-C-09 | C | Administrator requests cancellation of an unpaid order. |
| SW-C-10 | C | Customer requests cancellation from My Orders. |
| SW-C-11 | C | Customer abandons payment and returns several hours later. |
| SW-C-12 | C | Customer abandons payment and returns several days later. |
| SW-C-13 | C | Customer abandons payment and accesses My Orders from another device. |
| SW-C-14 | C | Cancelled payment receives a delayed successful notification. |
| SW-C-15 | C | Abandoned payment receives a delayed successful notification. |
| SW-C-16 | C | Cancellation is requested while payment verification is in progress. |
| SW-C-17 | C | Definitively cancelled payment releases reserved stock. |
| SW-C-18 | C | Unverified browser cancellation does not release stock prematurely. |
| SW-C-19 | C | Cancelled payment does not trigger inappropriate confirmation emails. |
| SW-C-20 | C | Cancelled payment remains excluded from recognized sales. |

### 37.4. Retry and Continue Checkout scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-R-01 | R | Registered customer retries a definitively failed payment. |
| SW-R-02 | R | Registered customer retries a definitively cancelled payment. |
| SW-R-03 | R | Registered customer logs out after failure and continues checkout after logging back in. |
| SW-R-04 | R | Registered customer continues checkout from My Orders. |
| SW-R-05 | R | Registered customer continues checkout from Order Details. |
| SW-R-06 | R | Registered customer retries from the payment result page. |
| SW-R-07 | R | Guest customer retries using the existing checkout session. |
| SW-R-08 | R | Guest customer retries using secure order recovery. |
| SW-R-09 | R | Guest customer attempts recovery after refreshing the browser. |
| SW-R-10 | R | Guest customer attempts recovery from another device. |
| SW-R-11 | R | Guest customer attempts recovery using an expired token. |
| SW-R-12 | R | Customer retries using a different card. |
| SW-R-13 | R | Customer fails twice and succeeds on the third attempt. |
| SW-R-14 | R | Customer retries while the previous payment remains unresolved. |
| SW-R-15 | R | Customer attempts to retry an already paid order. |
| SW-R-16 | R | Customer attempts to retry another customer's order. |
| SW-R-17 | R | Customer clicks Continue Checkout multiple times. |
| SW-R-18 | R | Customer initiates retries from multiple browser tabs. |
| SW-R-19 | R | Product becomes unavailable before retry. |
| SW-R-20 | R | Product price increases before retry. |
| SW-R-21 | R | Product price decreases before retry. |
| SW-R-22 | R | Product discount expires before retry. |
| SW-R-23 | R | Delivery charges change before retry. |
| SW-R-24 | R | Delivery address becomes invalid before retry. |
| SW-R-25 | R | Product variant becomes unavailable before retry. |
| SW-R-26 | R | Stock is successfully reserved again before retry. |
| SW-R-27 | R | New payment attempt receives a unique provider reference. |
| SW-R-28 | R | Earlier payment unexpectedly succeeds after a newer attempt is created. |
| SW-R-29 | R | Two provider transactions unexpectedly succeed for the same order. |
| SW-R-30 | R | Successful retry does not create duplicate confirmed orders. |
| SW-R-31 | R | Successful retry does not create duplicate invoices. |
| SW-R-32 | R | Successful retry does not deduct physical stock twice. |
| SW-R-33 | R | Successful retry does not generate duplicate confirmation emails. |
| SW-R-34 | R | Successful retry is counted only once in recognized sales. |

### 37.5. Inventory scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-I-01 | I | Stock reservation during registered checkout. |
| SW-I-02 | I | Stock reservation during guest checkout. |
| SW-I-03 | I | Stock reservation across multiple products. |
| SW-I-04 | I | Stock reservation across multiple variants. |
| SW-I-05 | I | Stock reservation across multiple inventory locations. |
| SW-I-06 | I | Successful payment consumes reservations exactly once. |
| SW-I-07 | I | Definitive failure releases reservations exactly once. |
| SW-I-08 | I | Definitive cancellation releases reservations exactly once. |
| SW-I-09 | I | Uncertain payment outcome preserves reservations appropriately. |
| SW-I-10 | I | Duplicate webhook does not deduct additional stock. |
| SW-I-11 | I | Duplicate failure notification does not release stock twice. |
| SW-I-12 | I | Two customers attempt to purchase the final available item. |
| SW-I-13 | I | Manual stock adjustment while a reservation exists. |
| SW-I-14 | I | Stock transfer while a reservation exists. |
| SW-I-15 | I | Inventory location deactivation while a reservation exists. |
| SW-I-16 | I | Reservation release fails during a database transaction. |
| SW-I-17 | I | Reservation consumption fails during a database transaction. |
| SW-I-18 | I | Payment succeeds after a reservation has been released. |
| SW-I-19 | I | Customer retries after reserved stock becomes unavailable. |
| SW-I-20 | I | Long-running reservations are identified for reconciliation. |

### 37.6. Email and notification scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-N-01 | N | Successful card payment generates the appropriate customer confirmation email. |
| SW-N-02 | N | Pending card payment does not generate a misleading successful-order email. |
| SW-N-03 | N | Failed card payment does not generate a successful-order email. |
| SW-N-04 | N | Cancelled card payment does not generate a successful-order email. |
| SW-N-05 | N | Successful retry generates only one successful-order confirmation. |
| SW-N-06 | N | Duplicate successful webhook does not generate duplicate emails. |
| SW-N-07 | N | Email delivery failure does not reverse a valid financial settlement. |
| SW-N-08 | N | Email delivery retry does not generate duplicate business events. |
| SW-N-09 | N | Admin receives appropriate notification after successful settlement. |
| SW-N-10 | N | Admin receives appropriate reconciliation alerts. |
| SW-N-11 | N | Unpaid card checkout does not create misleading confirmed-order notifications. |
| SW-N-12 | N | Sandbox email suppression prevents external email delivery. |
| SW-N-13 | N | Sandbox SMS suppression prevents external SMS delivery. |
| SW-N-14 | N | Order approval emails continue to function correctly. |
| SW-N-15 | N | Dispatch and delivery emails continue to function correctly. |
| SW-N-16 | N | Review request emails are not triggered for unpaid or unfulfilled orders. |
| SW-N-17 | N | Existing COD email behaviour remains unaffected. |

### 37.7. Admin and fulfilment scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-A-01 | A | Administrator views a pending card payment. |
| SW-A-02 | A | Administrator views a definitively failed payment. |
| SW-A-03 | A | Administrator views a cancelled payment. |
| SW-A-04 | A | Administrator views a successfully settled payment. |
| SW-A-05 | A | Administrator views multiple payment attempts. |
| SW-A-06 | A | Administrator views a payment requiring reconciliation. |
| SW-A-07 | A | Administrator attempts to approve an unpaid card order. |
| SW-A-08 | A | Administrator attempts to dispatch an unpaid card order. |
| SW-A-09 | A | Administrator attempts to manually mark an unverified card payment as paid. |
| SW-A-10 | A | Unauthorized administrator attempts financial recovery. |
| SW-A-11 | A | Administrator attempts cancellation while payment remains unresolved. |
| SW-A-12 | A | Authorized administrator performs a supported reconciliation action. |
| SW-A-13 | A | Successfully paid order proceeds through the normal approval workflow. |
| SW-A-14 | A | Successfully paid order proceeds through processing, dispatch and delivery. |
| SW-A-15 | A | Failed payment remains blocked from fulfilment. |
| SW-A-16 | A | Cancelled payment remains blocked from fulfilment. |
| SW-A-17 | A | Administrative actions create appropriate audit records. |

### 37.8. Invoice and financial reporting scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-D-01 | D | Pending card payment maintains an appropriate unpaid financial record. |
| SW-D-02 | D | Successful card payment updates invoice balances correctly. |
| SW-D-03 | D | Failed card payment does not produce a paid invoice. |
| SW-D-04 | D | Cancelled card payment does not produce a paid invoice. |
| SW-D-05 | D | Successful retry does not create duplicate invoices. |
| SW-D-06 | D | Price changes during retry are reflected consistently in financial records. |
| SW-D-07 | D | Successful card payment appears in recognized sales exactly once. |
| SW-D-08 | D | Pending card payment is excluded from recognized sales. |
| SW-D-09 | D | Failed card payment is excluded from recognized sales. |
| SW-D-10 | D | Cancelled card payment is excluded from recognized sales. |
| SW-D-11 | D | Multiple attempts do not inflate revenue. |
| SW-D-12 | D | Duplicate webhooks do not inflate revenue. |
| SW-D-13 | D | Payment method breakdown remains accurate. |
| SW-D-14 | D | Product sales quantities remain accurate. |
| SW-D-15 | D | Dashboard financial totals match detailed reports. |
| SW-D-16 | D | Exported reports match displayed report totals. |
| SW-D-17 | D | Refunds are reflected correctly where supported. |
| SW-D-18 | D | Existing COD reporting behaviour remains unchanged. |

### 37.9. Security scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-Q-01 | Q | Unauthorized customer attempts to access another order. |
| SW-Q-02 | Q | Unauthorized customer attempts to access another payment. |
| SW-Q-03 | Q | Customer manipulates the payable amount. |
| SW-Q-04 | Q | Customer manipulates the payment result URL. |
| SW-Q-05 | Q | Customer submits a fabricated payment success response. |
| SW-Q-06 | Q | Invalid webhook signature is rejected. |
| SW-Q-07 | Q | Duplicate webhook is handled safely. |
| SW-Q-08 | Q | Guest recovery token is expired. |
| SW-Q-09 | Q | Guest recovery token is revoked. |
| SW-Q-10 | Q | Guest recovery token is associated with another order. |
| SW-Q-11 | Q | Unauthorized administrator attempts payment settlement. |
| SW-Q-12 | Q | Unauthorized administrator attempts stock release. |
| SW-Q-13 | Q | Unauthorized administrator attempts a refund. |
| SW-Q-14 | Q | Hosted payment page URL is invalid. |
| SW-Q-15 | Q | Hosted payment page URL points to an unexpected domain. |
| SW-Q-16 | Q | Sensitive payment credentials are absent from frontend builds. |
| SW-Q-17 | Q | Sensitive credentials are absent from tracked repository files. |
| SW-Q-18 | Q | Local webhook tunnel does not expose unrelated backend endpoints. |
| SW-Q-19 | Q | Sandbox configuration cannot initiate live payments. |
| SW-Q-20 | Q | Local configuration cannot accidentally connect to staging or production databases. |

### 37.10. Environment compatibility scenarios

| Case ID | Profile | Execute this variation and verify its named outcome |
|---|---|---|
| SW-E-01 | E | Local registered card checkout. |
| SW-E-02 | E | Local guest card checkout. |
| SW-E-03 | E | Staging registered card checkout. |
| SW-E-04 | E | Staging guest card checkout. |
| SW-E-05 | E | Local successful payment settlement under separately authorized test conditions. |
| SW-E-06 | E | Staging successful payment settlement under separately authorized test conditions. |
| SW-E-07 | E | Local failed payment recovery. |
| SW-E-08 | E | Staging failed payment recovery. |
| SW-E-09 | E | Local cancelled payment recovery. |
| SW-E-10 | E | Staging cancelled payment recovery. |
| SW-E-11 | E | Local and staging use separate databases. |
| SW-E-12 | E | Local and staging use correct callback URLs. |
| SW-E-13 | E | Local and staging can operate simultaneously. |
| SW-E-14 | E | Local environment changes do not affect staging. |
| SW-E-15 | E | Staging environment changes do not affect localhost. |
| SW-E-16 | E | Temporary Cloudflare URL changes do not require source code changes. |
| SW-E-17 | E | Sandbox email suppression operates correctly in both environments. |
| SW-E-18 | E | Production live payment remains disabled unless separately authorized. |
| SW-E-19 | E | Existing COD checkout works in both environments. |

### 37.11. Execution record

For every ID record category and feature, requirement, preconditions, exact test data, environment, ordered actions, observed customer and admin views, API response, before/after order, payment, attempt, invoice, reservation and physical quantities, email/outbox, notification, reporting and audit evidence, existing and additional automation, manual verification, dependencies, priority, and outcome. Initial status for every row is Planned.

## 38. Cross-module impact analysis

| Dependency and evidence | Eligibility across outcomes | Retry and COD implications |
|---|---|---|
| Customer management and purchase history | Customer controller counts all online orders for the operational count, including unpaid/failed/cancelled; lifetime spending aggregates paid payment amounts and excludes cancelled/returned and flagged refunds. My Orders retains history intentionally. | Label counts as operational. One order with multiple attempts should preserve one count; enforce one paid financial application. Keep established COD reporting rules explicit. |
| Sales, accounting exports, popularity and recommendations | Scoped dashboard and product sales reports exclude unpaid card orders, preserve paid sales and apply report-specific cancel/refund filters. A universal popularity or merchant recommendation policy based on that exact scope was not established. | Audit each consumer and export; do not reuse raw order creation as purchase proof. Do not remove legitimate COD records by applying a paid-card-only predicate globally. |
| Reviews and purchase verification | Customer review verification and review invitation use paid and delivered requirements. Failed or cancelled unpaid orders cannot satisfy them. A settled but undelivered order also does not qualify. | Bind review eligibility to fulfilled order and item, not individual attempt. Preserve COD eligibility after its existing paid-delivered path. |
| Warranty and support | Warranty eligibility checks a paid associated order, excludes cancelled/returned orders and excludes draft/cancelled/refunded invoices. Support and operational history can intentionally see pending orders through their roles. | Use stable order/invoice/item identifiers, with financial status explicit; no automatic warranty from an attempt or draft. |
| Promo and discounts | Checkout validates usage limits at quote/submission and persists promotional context. Which counters are consumed at provisional commit versus released on later failure requires focused concurrent cap and compensation verification. | Future retry must define whether a promotion is retained, revalidated or replaced; avoid double consumption and preserve COD semantics. |
| Delivery, customer tracking and allocation | Delivery transitions and fulfilment use financial guard. Tracking and order reads can exist before fulfilment but do not authorize dispatch. | Re-evaluate charge and address on retry, preserve prior financial snapshot and keep COD guard path separate. |
| Stock confirmation, supplier operations and availability feeds | Quotes and product availability use physical minus held quantities; reservation/adjustment guards shield held stock. Receipt/import and catalogue sync are distinct operational paths. | Retry must reserve again against current stock. Test transfer, receiving and adjustments concurrently; avoid representing provisional reservations as physical sales or supplier returns. |
| Admin alerts, counters and filters | Checkout writes new-order alerts before card settlement. Admin history shows operational orders; scoped sales projections exclude unpaid card. | Add clear provisional state labels and alert only when actionable. Avoid adding new order events for every payment attempt. |
| Order documents and invoice print/download | Order document code distinguishes paid only when order and payment are both paid; draft docs may be visible through authorized paths. | Preserve invoice lineage, disclose unpaid/draft status and revising amounts; retain COD documents. |
| Retention, archive/delete, account deletion | Financial guard protects order history/irreversible operations; recovery tokens expire. No payment-aware universal purge/anonymization policy identified. | Retain evidence, attempts and bookings; design erasure/pseudonymization and refund retention separately. Avoid deleting customer association needed for authorization during retry. |
| Mobile, accessibility and localization | Responsive selection and result UI, status live region and LKR display are present. No new mobile/browser assistive audit executed. | Test focus after redirects, status announcements and localized LKR rounding; preserve COD UI and existing checkout layouts. |

## 39. Existing rules and hidden assumptions

| Assumption | Source finding and proposed rule |
|---|---|
| Created order means completed checkout or is eligible for approval | A card order is committed provisionally and cart/session is consumed; email/admin notification language can imply placement. Server financial guard blocks unpaid approval and dispatch. Treat order creation as a provisional operational event and financial verification as a distinct milestone. |
| Exactly one payment, attempt, provider reference or invoice | Card services require one eligible payment and reject prior attempts. Merchant invoice and scoped provider IDs uniquely identify attempts; IDs and evidence must remain immutable. Invoice creation is application-driven and checkout creates a draft. Retry must use multiple immutable attempts with one applied success and versioned financial amounts, while keeping one invoice lineage. |
| Every order deducts stock and immediately issues an invoice | False for card. Checkout reserves; verified success consumes/deducts and marks paid. COD keeps its existing stock path. Never restore stock merely because a provisional card order is cancelled. |
| Every order triggers customer and admin confirmation | Provisional card order can trigger checkout-time mail when unsuppressed, and admin in-app record already exists at creation. Decouple pending notifications from verified paid confirmation and deduplicate across retries. |
| Every non-cancelled order contributes sales or every unpaid order is COD | Scoped sales exclude unpaid card; operational counts can include it. Unpaid orders can be card or COD. Classify by method, financial status and reporting purpose. |
| Failed, cancelled, expired or browser returned means irreversible | No. Trust signed evidence and confirmed finality. Browser status and age cannot authorize credit, stock release or a second attempt. |
| Every customer is registered or returns; every callback is immediate and unique | Guest flow and independent callback handling exist; dedupe anticipates replay. Recovery must tolerate missing browser, disconnected customers and delayed or contradictory events. |

## 40. Provider capability and dependencies

PAYable's public SDK repository documents the Merchant Key/Token, hosted payment routing and callback shape. It describes status 1 success, status 2 failure, signed notification fields, a public callback, and an example HTTP body with Status 200. The browser return is not authoritative. The requester reported genuine local redirection earlier. This audit has no independent provider operation, callback replay, or settlement evidence. [PAYable SDK public documentation](https://github.com/payable/ipg-js#listening-to-payment-notification-data)

| Capability | Classification and consequence |
|---|---|
| SDK hosted card screen and notification signature | Confirmed by official public documentation; requester-reported local initiation separately. Runtime success/settlement not verified by audit. |
| Status 1 and 2 and public callback, localhost callback | Meanings and public callback requirement documented. A direct localhost callback is explicitly unsupported in the documented flow. |
| Failure or cancellation irreversibility, later success, session expiry semantics | Unconfirmed; requires direct confirmation before release, retry, abandonment sweeper or cancellation finality. |
| Authenticated status inquiry, SDK status lookup/current-session resume, explicit cancellation | No independent supported/authenticated capability confirmed. The application's status view is local and cannot supply authoritative finality. |
| Invoice reference reuse, new-reference rules, multiple attempts and provider idempotency | Source uses a unique merchant invoice reference per attempt. Provider guarantees, idempotency and session reuse are unconfirmed; required before automated sequential retry. |
| Provider transaction-reference uniqueness and scope | Provider fields documented; uniqueness scope and collision handling require direct confirmation. Source enforces scoped uniqueness for applied references. |
| Failure/cancel/expiry notifications, ACK and retries | Callback failure code and ACK example documented. Which terminal events emit, retry schedule, response classification, and delivery guarantees require confirmation. |
| Out-of-order, delayed delivery, provider replay or status query | Unconfirmed. Needed for paid evidence recovery, backlog and late success design. |
| Refunds in SDK and Business credentials | SDK payment documentation does not establish refund capability. Application legacy refund code uses separate Business configuration. Provider refund semantics, signatures, caps and callback/auth requirements need confirmation before rollout. |
| Sandbox domain rules, local/staging credential reuse, dedicated merchant recommendation and Quick Tunnel | No confirmed general authorization for simultaneous reuse or temporary hostnames. Validate with PAYable for each approved sandbox origin and protect environment separation. |

Ask PAYable for documented finality and later-success rules before release/expiry, authenticated inquiry and replay before operator recovery, reference and idempotency rules before retry, callback timing and event/ACK semantics before setting delivery SLAs, refund APIs and verified outcomes before initiating refunds, and merchant/domain/tunnel scope before concurrent local/staging acceptance. No provider was contacted.

## 41. Current versus desired business behaviour

The matrix groups controls that share the same source and acceptance boundary. Runtime evidence means the read-only local snapshot and earlier requester/manual evidence, not a new paid run. Source and test families refer to the earlier audit sections and inventory.

| ID / area | Desired rule | Current source and runtime | DB / customer / admin impact | Test evidence and gap | Future rule / external dependency / priority |
|---|---|---|---|---|---|
| 41.1-A Prices and quote | Visible method prices and validated server quote | Pricing/checkout controllers and frontend; earlier real local quotes and availability | Trusted amount, delivery, customer/address and chosen method; UI has both prices; admin receives snapshot | Quote, guest/cart and browser fixtures; mobile and provider acceptance remain | Preserve local quote isolation and backend repricing. Medium. |
| 41.1-B Pending purchase | Identifiable pending order, reserve only, no recognized sale or fulfilment | Checkout writes provisional state; stock service and financial guard; scoped sales queries | Order/payment/invoice/hold rows; pending result; Admin sees activity with financial gate | Disposable reservations and reports; paid hosted path unverified | Keep pending/draft labels and test operational counters. High. |
| 41.1-C Confirmations | No successful confirmation prior to settlement | Checkout email/new-order triggers currently occur at provisional creation when authorized | Customer may see misleading mail; admin sees provisional event | Email and notification fixtures; trigger policy gap | Send successful receipt/notification after verified commit only. High. |
| 41.2-A Evidence and settlement | Persist verified evidence and apply a success once | Parser, signature, evidence and settlement; inspected local gate off | Paid payment and order status; confirmed attempt, reference/date, invoice balances, consumed reserve, exact physical deduction and movement; one durable outbox | Disposable atomic, duplicate and concurrent tests; no new hosted success | Approve one isolated real provider acceptance and confirm replay rules. Critical. |
| 41.2-B Actions, UI and reports | Paid result across result/My Orders/Admin and one sale; approval then delivery | Authorized status maps consistent paid state, orders and payments visible separately, guarded workflow, scoped reports | One order financial outcome; operational approval remains distinct | Browser mock, guarded fulfilment and report tests; real callback-to-dashboard needs acceptance | Verify all projected views and exports against settled fixture. High. |
| 41.2-C Paid communication | One paid receipt and appropriate Admin event | Durable outbox written; paid sender not registered | Commit survives mail failure; user/admin delivery not established | Outbox tests but runtime transport absent | Wire authorized consumer with delivery dedupe and gated mail. High. |
| 41.3 Definitive failure | Unpaid, failed attempt, release, no physical deduction/paid invoice/sale/fulfilment or success notice; preserve history and enable eligible recovery | Audited trusted-finality path exists under gate; adapter unwired; ordinary signed failure remains review; no initiated retry | Possible held stock; unchanged financial balances; status/account recovery narrower than desired; ordinary approval blocked | Disposable recovery, conflict and rollback tests | Authenticate irreversible failure, harden notice policy, then implement registered/guest retry. High external dependency. |
| 41.4 Definitive cancellation | Recorded terminal cancel, unpaid invoice, release without deduction, history and eligible continue | Attempt enum supports cancelled; ordinary uninitiated cancellation guarded; initiated cancellation finality/retry absent | Browser cancel leaves hold; no reliable provider-final action or Continue Checkout | Cancellation guard and recovery fixtures; provider terminal semantics missing | Confirm final cancellation, implement audited transition and exception handling before retry. High. |
| 41.5 Uncertain outcome | No paid or definitive failure claim, no duplicate charge, retain stock, recover and reconcile | Unknown/review state, attempt lock, evidence journal and guest/customer status; no poller or trusted inquiry adapter | Potential aged holds and manual backlog; UI offers check status; admin/reports distinguish unpaid, no fulfilment | Failure/recovery tests; no operational SLA or externally verified finality | Use aged review, safe recovery, deferred confirmation and audited operator decisions. High. |



### Per-file test source inventory

Representative declared scenarios and dependency markers below are discovery evidence. A fixture marker does not prove every side effect is isolated. Disposable SQL cases can write fixture records and schema. Other tests may open local sockets or modify in-memory/browser state. Independently verify mock transports and notification suppression before execution.

| File | Representative declared scenario | Fixture and scenario markers |
|---|---|---|
| Backend/src/tests/adminNotificationAudit.test.js | marked-read audit captures safe metadata and accurate old/new states / marking an already-read notification does not record another audit event | Node source/fixture test, stubs, negative paths |
| Backend/src/tests/adminNotificationAuthorization.test.js | only Admin can view or update notification settings / Admin can retrieve settings and update another Admin preferences | Node source/fixture test, stubs, registered |
| Backend/src/tests/adminNotificationController.notifyAdmins.test.js | notifyAdmins filters recipients by preference and propagates the transaction / notifyAdmins maps notification types to the matching preference | Node source/fixture test, stubs, notification-sensitive |
| Backend/src/tests/checkoutPaymentStatus.test.js | cash checkout remains unpaid / COD alias remains unpaid | Node source/fixture test, guest, registered |
| Backend/src/tests/checkoutQuotation.test.js | quote binds buyer, delivery, promotion, method, SKU, quantity and price until expiry | Node source/fixture test, guest |
| Backend/src/tests/customerCheckoutController.variant.test.js | checkout prefers a valid variant-specific price over the parent price / checkout rejects missing variant price without parent fallback | Node source/fixture test, stubs, notification-sensitive, registered, duplicate/race, negative paths |
| Backend/src/tests/deliveryController.test.js | dispatch rejects missing tracking number or courier / valid dispatch saves details, creates history and sends tracking email | Node source/fixture test, stubs, negative paths |
| Backend/src/tests/deliveryPhoneSearchQuery.test.js | delivery phone search keeps the order alias in the paginated query scope / normal delivery listing remains paginated without phone replacements | Node source/fixture test, stubs, negative paths |
| Backend/src/tests/deliveryTrackingUrlMigration.test.js | delivery tracking URL migration adds a nullable URL column and rolls it back | Node source/fixture test |
| Backend/src/tests/emailService.test.js | sandbox email suppression blocks transport before delivery / Mailpit uses local SMTP without authentication | Node source/fixture test, stubs, notification-sensitive, negative paths |
| Backend/src/tests/exactDeliveryPricing.test.js | actual COD delivery pricing: ${label} / configured area rates remain authoritative | Node source/fixture test, negative paths |
| Backend/src/tests/gatewayAdmin.mysql.test.js | admin overview on disposable MySQL / empty evidence queue | disposable SQL, fixture writes, negative paths |
| Backend/src/tests/gatewayAdmin.test.js | exact refund balance without refunds / completed and reserved balances are separate | Node source/fixture test, loopback fixture, negative paths |
| Backend/src/tests/gatewayAdminReconciliation.mysql.test.js | admin reconciliation on disposable MySQL / empty queue is genuinely empty | disposable SQL, fixture writes, negative paths |
| Backend/src/tests/gatewayApplication.test.js | application gate defaults to disabled / provider must also be enabled | Node source/fixture test, mock/injected HTTP, guest, registered, negative paths |
| Backend/src/tests/gatewayApplicationModels.test.js | gateway application uses valid model attributes | Node source/fixture test |
| Backend/src/tests/gatewayApplicationRoutes.test.js | disabled router blocks all gateway operations / customer session requires authentication | Node source/fixture test, loopback fixture, guest, registered, duplicate/race, negative paths |
| Backend/src/tests/gatewayAttemptProvenance.mysql.test.js | provenance migration safely upgrades existing attempts and rolls back on disposable MySQL | disposable SQL, fixture writes |
| Backend/src/tests/gatewayAttemptProvenanceMigration.test.js | provenance migration adds an unknown default for historical attempts / provenance migration refuses rollback when classifications exist | Node source/fixture test, negative paths |
| Backend/src/tests/gatewayDeliveryProtection.test.js | uninitiated card cannot progress delivery / verified card can progress delivery | Node source/fixture test, negative paths |
| Backend/src/tests/gatewayFinancialGuard.test.js | guard reads financial records using ordered transaction locks / production fulfillment rejects confirmed sandbox records | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/gatewayLifecycle.mysql.test.js | gateway lifecycle on disposable MySQL / migration upgrades, resumes partial DDL, rolls back and upgrades again | disposable SQL, fixture writes, duplicate/race, negative paths |
| Backend/src/tests/gatewayOrchestration.mysql.test.js | gateway orchestration on disposable MySQL / durable reservation precedes provider dispatch | disposable SQL, fixture writes, mock/injected HTTP, duplicate/race, negative paths |
| Backend/src/tests/gatewayOrchestration.test.js | disabled gateway rejects construction / explicit transport is mandatory | Node source/fixture test, mock/injected HTTP, notification-sensitive, duplicate/race, negative paths |
| Backend/src/tests/gatewayOrderProtection.test.js | ${status} requires fulfillment validation / ${status} requires cancellation validation | Node source/fixture test, negative paths |
| Backend/src/tests/gatewayPaymentEvidence.mysql.test.js | gateway evidence on disposable MySQL / migration upgrades and resumes safely | disposable SQL, fixture writes, duplicate/race, negative paths |
| Backend/src/tests/gatewayPaymentEvidence.test.js | disabled gateway rejects ingestion service / valid evidence preserves signed representations | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/gatewayPaymentOutbox.mysql.test.js | isolated MySQL notification lifecycle / migration creates required tables | disposable SQL, fixture writes, notification-sensitive, duplicate/race, negative paths |
| Backend/src/tests/gatewayPaymentOutbox.test.js | disabled without explicit transport / no eligible record returns idle | Node source/fixture test, notification-sensitive, negative paths |
| Backend/src/tests/gatewayReconciliation.test.js | reconciliation is disabled by default / live reconciliation remains disabled | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/gatewayRecovery.mysql.test.js | recovery credentials on disposable MySQL / migration creates recovery table | disposable SQL, fixture writes, guest, registered, duplicate/race, negative paths |
| Backend/src/tests/gatewayRecovery.test.js | recovery service disabled by default / valid guest order receives random recovery credential | Node source/fixture test, guest, registered, negative paths |
| Backend/src/tests/gatewayRecoveryAudit.mysql.test.js | gateway recovery audit schema upgrades and preserves records on rollback | disposable SQL, fixture writes, negative paths |
| Backend/src/tests/gatewayRecoveryAuditMigration.test.js | recovery audit migration stores scoped attempts without payment payloads / recovery audit rollback preserves historical administrative actions | Node source/fixture test, negative paths |
| Backend/src/tests/gatewayRecoveryRoutes.test.js | guest recovery issuance uses checkout header / missing checkout authorization is rejected | Node source/fixture test, loopback fixture, guest, negative paths |
| Backend/src/tests/gatewayRefund.mysql.test.js | settlement on disposable MySQL / refund migration is repeatable | disposable SQL, fixture writes, mock/injected HTTP, duplicate/race, negative paths |
| Backend/src/tests/gatewayRefund.test.js | disabled refund service fails closed / full refund reserves exact original amount | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/gatewayRouterFactory.test.js | gateway routers are disabled by default / production cannot activate customer gateway | Node source/fixture test, mock/injected HTTP, notification-sensitive |
| Backend/src/tests/gatewaySecondaryMutationProtection.test.js | ${controller}.${handler} rejects direct mutation / ${route} remains read-only | Node source/fixture test, negative paths |
| Backend/src/tests/gatewaySettlement.mysql.test.js | settlement on disposable MySQL / disabled gateway cannot settle | disposable SQL, fixture writes, notification-sensitive, duplicate/race, negative paths |
| Backend/src/tests/gatewaySettlementConflict.test.js | recognizes ${key} / rolls back before journaling ${key} | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/grantNotificationsViewMigration.test.js | migration inserts only missing role links and tracks only the links it creates / migration creates an empty tracker when every assignment already exists, and down succeeds | Node source/fixture test |
| Backend/src/tests/inventoryStockController.variant.test.js | online stock count rejects a variant belonging to another item / online stock count rejects an inactive variant | Node source/fixture test, stubs, duplicate/race, negative paths |
| Backend/src/tests/invoiceAdminOnlyRoutes.test.js | all invoice endpoints require admin authentication and invoices.view / customer and guest routes do not expose invoice documents | Node source/fixture test, guest, duplicate/race |
| Backend/src/tests/invoiceEmailIntegration.test.js | registered and guest COD checkout use the saved invoice attachment service / COD completion requests a final attachment only after lifecycle completion | Node source/fixture test, guest, registered |
| Backend/src/tests/invoiceFinalEmailMigration.test.js | final invoice email migration adds durable delivery state and retry fields | Node source/fixture test |
| Backend/src/tests/invoicePdfService.test.js | draft PDF identifies COD as unpaid and presents the reconciled invoice summary / full invoice generation requires trusted paid order state | Node source/fixture test, negative paths |
| Backend/src/tests/invoicePresentationService.test.js | COD pending and shipped orders remain draft / COD becomes final only after completion and confirmed payment | Node source/fixture test, negative paths |
| Backend/src/tests/notificationController.auditSnapshot.test.js | notification audit snapshot stores title and message lengths without content | Node source/fixture test, stubs |
| Backend/src/tests/notificationPreferenceController.behavior.test.js | notification preference controller behaviour / rejects an empty request body | Node source/fixture test, stubs, registered, duplicate/race, negative paths |
| Backend/src/tests/notificationPreferenceController.test.js | notification preference controller validation rules / rejects empty request bodies | Node source/fixture test, registered, negative paths |
| Backend/src/tests/notificationRolePermissions.test.js | Manager, Staff and Sales receive notifications.view and no other default permissions change / Admin still receives every catalog permission and Super Admin defaults are untouched | Node source/fixture test |
| Backend/src/tests/orderAddressDeliveryLocationMigration.test.js | order address migration adds nullable delivery location references | Node source/fixture test |
| Backend/src/tests/orderStatusController.test.js | walk-in order can be confirmed without a customer account / registered customer receives an in-app notification and email | Node source/fixture test, stubs, notification-sensitive, registered, duplicate/race, negative paths |
| Backend/src/tests/paidOrderInvoiceEmailService.test.js | verified ${paymentMethod} payment sends one final Admin PDF / registered customer email is used when the order has no guest email | Node source/fixture test, stubs, guest, registered, duplicate/race, negative paths |
| Backend/src/tests/payableClient.test.js | configuration is environment-specific and credentials are omitted from inspection / disabled client fails before authentication or session creation | Node source/fixture test, mock/injected HTTP, notification-sensitive, negative paths |
| Backend/src/tests/payableSandboxDatabaseIdentity.test.js | sandbox identity requires approved flags and matching live connection identity / rejects nonlocal, wrong port, wrong database, production and live configuration | Node source/fixture test, negative paths |
| Backend/src/tests/payableSandboxWebhookForwarder.test.js | sandbox return and logo stay on the documented local origin | Node source/fixture test, loopback fixture, negative paths |
| Backend/src/tests/payableStagingSdk.test.js | SDK posts the exact LKR amount and invoice signature to the sandbox / rejects invalid  | Node source/fixture test, mock/injected HTTP, notification-sensitive, negative paths |
| Backend/src/tests/payableWebhookParser.test.js | preserves numeric amount and status lexemes / preserves quoted signed values | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/productStockHistory.test.js | products with no variant stock record or movement are hidden / a zero-quantity variant stock record without receipt history is insufficient | Node source/fixture test, stubs |
| Backend/src/tests/reportSales.mysql.test.js | dashboard and online reports recognize discounted product revenue | disposable SQL, fixture writes, stubs |
| Backend/src/tests/stagingAuthenticationSecrets.test.js | accepts independent staging authentication secrets / rejects invalid  | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/stagingDatabaseIdentity.test.js | accepts authorized staging database identity / rejects ${name} before querying | Node source/fixture test, negative paths |
| Backend/src/tests/stagingEmailIsolation.test.js | suppresses permanent staging emails / suppresses staging emails when PAYable is enabled | Node source/fixture test, negative paths |
| Backend/src/tests/stagingEnvironment.test.js | recognizes explicit staging environment / accepts authorized staging configuration | Node source/fixture test, negative paths |
| Backend/src/tests/stagingExternalIntegrations.test.js | rejects enabled integration:  / accepts disabled integration:  | Node source/fixture test, mock/injected HTTP, notification-sensitive, negative paths |
| Backend/src/tests/stagingFilesystemIdentity.test.js | accepts authorized storage directory / inspects every directory path component | Node source/fixture test, negative paths |
| Backend/src/tests/stagingIdentityDetection.test.js | detected staging rejects copied production configuration | Node source/fixture test, negative paths |
| Backend/src/tests/stagingMigrationRunner.test.js | verified release files and baseline ledger / rejects  | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/stagingOAuthIsolation.test.js | blocks staging OAuth endpoint  / preserves production OAuth endpoint  | Node source/fixture test |
| Backend/src/tests/stagingRuntimeConfiguration.test.js | accepts authorized staging runtime configuration / rejects unauthorized ${name} | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/stagingStartupDatabase.test.js | verifies both databases before startup writes / rejects incorrect startup database identity | Node source/fixture test, negative paths |
| Backend/src/tests/stagingStartupProtection.test.js | startup rejects ${name} / valid staging configuration passes initial startup guard | Node source/fixture test, duplicate/race, negative paths |
| Backend/src/tests/stagingStockConfirmation.test.js | staging suppresses enabled stock confirmation settings / staging rejects stock confirmation settings changes | Node source/fixture test, negative paths |
| Backend/src/tests/stagingWorkerIsolation.test.js | blocks  / prevents staging standalone startup of  | Node source/fixture test |
| Backend/src/tests/stockConfirmationService.test.js | Stock confirmation threshold: ${price} / Cart total does not trigger unit price threshold | Node source/fixture test, stubs, negative paths |
| Backend/src/tests/storeProductStockVisibility.test.js | public product listings include never-stocked products when otherwise eligible / direct customer variant endpoint exposes eligible never-stocked products as out of stock | Node source/fixture test, stubs, negative paths |
| Backend/src/tests/variantCartReview.test.js | two SKUs keep independent cart lines, quantities, stock and signed-in quote prices / guest cart, method-specific quotes and simulated order agree for two SKUs of the same item | Node source/fixture test, stubs, notification-sensitive, guest, negative paths |
| Frontend/Admin/src/api/gatewayAdminApi.test.mjs | overview uses read-only endpoint / unsafe identifiers cannot invoke API | Node source/fixture test, negative paths |
| Frontend/Admin/src/pages/sales/invoiceAdmin.test.js | invoice viewer route is restricted by the existing invoice permission / invoice list provides lifecycle filters and all required admin actions | Node source/fixture test |
| Frontend/Customer/src/services/gatewayPayment.test.mjs | gateway is disabled by default / customer session sends no financial fields | Node source/fixture test, guest, duplicate/race, negative paths |
| Frontend/Customer/src/services/gatewayPaymentFlow.test.mjs | an unrelated pending order is preserved and the new checkout redirects once / disabled flow cannot dispatch | Node source/fixture test, guest, duplicate/race, negative paths |
| Frontend/Customer/src/services/gatewayPersistentRecovery.test.mjs | guest recovery is issued before payment dispatch / persistent storage contains only read-only credential | Node source/fixture test, guest, registered, negative paths |
| Frontend/Customer/src/services/gatewayRecovery.test.mjs | guest issues recovery through checkout header / recovery status uses dedicated authorization header | Node source/fixture test, guest, negative paths |
| Frontend/Customer/tests/stagingSdk-browser.test.mjs | compiled staging checkout follows backend capability and ignores forged return status | browser/local fixtures, mock/injected HTTP, guest, negative paths |

### 41.6 After successful retry

**PROPOSED · Not implemented.** One existing purchase retains every historical attempt with its original amount, quote revision, signed evidence and provider references. Before retry, prove the prior attempt terminal and the purchase unpaid, revalidate current variants, quantities, prices, discounts, delivery and stock, obtain explicit acknowledgement of a changed payable total and then acquire a replacement hold. Generate a distinct merchant reference and retain the provider's own scoped references. Apply exactly one successful settlement under a locked purchase-wide invariant. The winner confirms the attempt, pays the associated payment and order financial state, updates the existing invoice lineage, and creates one set of stock movements, paid notices, and recognized sales. Preserve unexpected additional success evidence in a reconciliation case; do not create a second order or automatically charge/refund without authority. Current blockers are the prior-attempt refusal in `gatewayOrchestrationService.js`, single-attempt checks in application status/settlement/financial guard, the order/stock hold uniqueness model, and absent trusted finality. See R cases in §37.

## 42. Recommended future architecture

**PROPOSED throughout this section.** The implemented architecture remains the diagram in §5. Recommend **C, a hybrid pending purchase**, using the existing order ID as the purchase identity. This preserves order references, guest and registered scope, invoice lineage and foreign-key relationships while explicitly separating a pending purchase from a paid order eligible for operations. No rewrite or environment activation is proposed as an audit action.

| Dimension | A · Reuse order with attempt history | B · Pre-order purchase session | C · Hybrid with explicit pending classification |
|---|---|---|---|
| Financial integrity and retry | Existing financial joins; needs a purchase-wide winner and revised eligibility everywhere | Session owns attempted payments and must materialize the order exactly once | Existing joins plus an explicit eligibility boundary and atomic winner |
| Registered/guest UX | My Orders can reopen identity, but provisional and operational states can appear conflated | Separate recovery list before order exists; new guest handoff and authorization | Pending purchase view in My Orders; same guest identity with purpose-scoped recovery |
| Stock and invoice | Existing order-keyed hold and draft; add revision/hold history | New session-linked holds and post-settlement conversion; redesign invoice/ref linkage | Preserve order-keyed lineage, version holds and quotes; draft until verified success |
| Admin and reporting | Requires every operational view and report to interpret financial status correctly | Provisional rows absent from order lists; reconciliation must join two namespaces | Explicit pending/review filters and eligibility used by operations and recognized sales |
| Reconciliation/security | Existing scoped tokens and evidence; strengthen per-attempt identity and permissions | New session permissions, cleanup hazards, and approved-without-order exception | Preserve audit identity, add isolated inactive-attempt review, scoped guest action and operator controls |
| DB and engineering | Medium–large; backfill classifications inferred across legacy states if needed | Very large; new parent links, migration and cutover across major modules | Large; additive classification/quote/hold/idempotency migrations, targeted view changes |
| Migration and COD | Lower structural breakage, higher risk of accidentally showing unpaid as confirmed | Highest migration risk and parallel legacy handling; keep COD on its current flow | Explicit feature scope preserves COD and legacy read paths; classify historical records only with verified associations |
| Environment and production | Shared code possible; production blocked pending verification | Shared code possible; adds more topology and recovery dependencies | Shared local/staging profiles remain; production still needs separate approval, provider evidence and acceptance |
| Maintainability | Business logic distributed unless a common eligibility service is adopted | Clean prospective separation at the cost of separate lifecycle systems | One purchase identity with centralized policy; make payment and operations separate views |

**A.** Keep one order, one financial obligation and one invoice lineage. Add immutable quote revisions and a snapshot per attempt. Introduce a unique purchase-wide applied settlement record, keep unique merchant and scoped provider references, and add versioned holds with only one active hold set per eligible purchase. Preserve provider history and separate any late financial evidence from the applied winner. Revalidate address, total, price, promo and stock under locks. Only process address/amount changes under a new customer-approved revision. Do not allow card-to-COD conversion by default; an approved conversion would need verified terminal proof, stock/fee recalculation and explicit treatment of later callbacks. Reuse Checkout presentation under a recovery API, not normal cart submission. Existing financial guard must require verified settlement before accepting the order operationally.

**B.** A dedicated session would hold the identity, SKU/quantity, quote/discount/delivery snapshots, currency, amount, reservation set, payment evidence and attempt links, expiry policy and recovery grants. Current orchestration, stock reservation and invoice settlement join an existing order, payment and order-keyed holds. New parent links, migration of pre-existing orders, revised recovery/navigation and order creation in the same transaction as settlement would be necessary. A verified provider success with failed order materialization must remain durable and recoverable with one conversion key, no fulfilment and no automatic second charge. Invoices could be issued at verified conversion, with a separate provisional record if required. This simplifies order counts but raises reconciliation and migration complexity.

**C.** Add an explicit recoverable classification or versioned state from one authoritative purchase policy rather than exposing a second operational order. A provisional card purchase remains pending/unpaid, draft invoice remains unpaid, and stock is held by version. Admin and My Orders show pending purchase and attempt history distinctly. Only atomic payment settlement sets financial eligibility for ordinary approval; fulfilment is still a separate authorized action. For old unpaid orders, verify evidence, invoice and reservation lineage before classification. Quarantine ambiguous records rather than backfilling false finality. Keep the existing COD path and reporting policy.

### 42.5 Proposed sequence diagrams

#### Proposed sequence 1 · Registered successful card payment

```mermaid
flowchart LR
  s0["Owner accepts quote"]
  s1["Provisional purchase and hold"]
  s2["Unique SDK attempt"]
  s3["Signed success"]
  s4["Atomic settlement"]
  s5["Admin approval"]
  s0 --> s1 --> s2 --> s3 --> s4 --> s5
```

#### Proposed sequence 2 · Guest successful card payment

```mermaid
flowchart LR
  s0["Guest session and quote"]
  s1["Scoped recovery grant"]
  s2["Unique SDK attempt"]
  s3["Signed success"]
  s4["Atomic settlement"]
  s5["Authorized guest receipt"]
  s0 --> s1 --> s2 --> s3 --> s4 --> s5
```

#### Proposed sequence 3 · Definitive failure

```mermaid
flowchart LR
  s0["Signed failure or case"]
  s1["Authenticate independent finality"]
  s2["Lock purchase and check no success"]
  s3["Audit terminal outcome and release hold"]
  s4["Offer eligible recovery"]
  s0 --> s1 --> s2 --> s3 --> s4
```

#### Proposed sequence 4 · Definitive cancellation

```mermaid
flowchart LR
  s0["Cancel request"]
  s1["Verify provider cancellation or prove never initiated"]
  s2["Lock purchase"]
  s3["Record cancellation and release eligible hold"]
  s0 --> s1 --> s2 --> s3
```

#### Proposed sequence 5 · Abandoned or uncertain payment

```mermaid
flowchart LR
  s0["Browser disappears or transport uncertain"]
  s1["Keep blocking attempt and hold"]
  s2["Open aged review case"]
  s3["Resolve using authenticated provider evidence"]
  s0 --> s1 --> s2 --> s3
```

#### Proposed sequence 6 · Registered Continue Checkout

```mermaid
flowchart LR
  s0["Authenticate owner"]
  s1["Prove prior terminal outcome"]
  s2["Requote current stock and prices"]
  s3["Customer accepts revision"]
  s4["Lock and reserve"]
  s5["New unique attempt"]
  s0 --> s1 --> s2 --> s3 --> s4 --> s5
```

#### Proposed sequence 7 · Guest recovery

```mermaid
flowchart LR
  s0["Validate scoped guest proof"]
  s1["Read purchase status"]
  s2["Recover terminal purchase with separate action grant"]
  s3["Requote and reconfirm"]
  s4["Reserve and create one attempt"]
  s0 --> s1 --> s2 --> s3 --> s4
```

#### Proposed sequence 8 · Multiple attempts one purchase

```mermaid
flowchart LR
  s0["First immutable attempt"]
  s1["Verified terminal and release"]
  s2["Second immutable attempt"]
  s3["Verified success wins purchase lock"]
  s4["Old attempts retained"]
  s0 --> s1 --> s2 --> s3 --> s4
```

#### Proposed sequence 9 · Late success

```mermaid
flowchart LR
  s0["Earlier attempt finalized or hold released"]
  s1["Persist signed late evidence"]
  s2["Freeze further charge path"]
  s3["Reconcile provider funds and stock"]
  s4["Authorized exception resolution"]
  s0 --> s1 --> s2 --> s3 --> s4
```

#### Proposed sequence 10 · Duplicate successful provider payments

```mermaid
flowchart LR
  s0["Two distinct successful references"]
  s1["Persist both events"]
  s2["Purchase unique winner applies once"]
  s3["Additional payment opens case"]
  s4["Approved reversal where supported"]
  s0 --> s1 --> s2 --> s3 --> s4
```

#### Proposed sequence 11 · Administrative reconciliation

```mermaid
flowchart LR
  s0["Authorized operator opens case"]
  s1["Correlate order attempt evidence and provider proof"]
  s2["Second approval for financial exceptions"]
  s3["Apply idempotent decision"]
  s4["Audit and review outcome"]
  s0 --> s1 --> s2 --> s3 --> s4
```

#### Proposed sequence 12 · Refund and post-payment cancellation

```mermaid
flowchart LR
  s0["Paid order"]
  s1["Authorize refund eligibility and amount"]
  s2["Reserve remaining refundable balance"]
  s3["Verify provider refund proof"]
  s4["Apply adjustment once"]
  s5["Restock only at authorized physical disposition"]
  s0 --> s1 --> s2 --> s3 --> s4 --> s5
```

#### Proposed sequence 13 · Stock reservation lifecycle

```mermaid
flowchart LR
  s0["Locked available inventory"]
  s1["Versioned active hold"]
  s2["Verified terminal release or verified success consumption"]
  s3["Preserve hold and movement history"]
  s0 --> s1 --> s2 --> s3
```

#### Proposed sequence 14 · Invoice lifecycle

```mermaid
flowchart LR
  s0["Draft and quote revision"]
  s1["Atomic verified settlement"]
  s2["Paid invoice with immutable reference"]
  s3["Verified refund adjustment where authorized"]
  s0 --> s1 --> s2 --> s3
```

#### Proposed sequence 15 · Email and notification lifecycle

```mermaid
flowchart LR
  s0["Durable paid commit and event"]
  s1["Lease outbox record"]
  s2["Authorized idempotent delivery"]
  s3["Record sent or bounded retry"]
  s4["Alert on terminal delivery failure"]
  s0 --> s1 --> s2 --> s3 --> s4
```

### 42.6 Financial invariants and enforcement

| Invariant | Proposed enforcement |
|---|---|
| Browser return and unverified webhook cannot pay; uncertain outcome is never final | Return route only reads. Verify raw signature, merchant, scope and stored digest. Bind references, exact amount/currency and provenance; independent proof for terminal classification. |
| Preserve attempt amount, reference and history | Immutable attempt quote revision, normalized minor units, unique merchant reference and scoped provider reference constraints. Append evidence and history; never overwrite the prior attempt with a retry. |
| One applied success; preserve additional successes and protect retries | Parent purchase lock plus unique winning settlement row; unique blocking attempt; evidence dedupe; late/extra event committed as case; never automatic redispatch or silent refund. |
| No repeated financial effects, stock consumption or invalid late deduction | Transaction covering winner, payment, attempt, invoice, stock and movements; unique semantic movement keys and versioned holds; validate ownership and availability under same stock locks. No automatic late deduction after release. |
| No unpaid fulfilment or recognized card sale | Shared server financial eligibility policy used by order/delivery mutations, queues and finance reports. Separate operational classification; independent COD rules. |
| Crash consistency and notice isolation | Reserve and commit attempt before outbound call, retain unknown state for review, ingest durable evidence, atomic settlement/outbox, idempotent delivery with bounded retries. Email failure cannot roll back committed settlement. |

## 43. Prioritized development roadmap and task register

All rows are proposed. Complexity is relative, with no duration estimates. A missing prerequisite blocks activation of the dependent operation, not design or isolated fixture work. See §37 for case IDs and outcomes. Use additive migrations and keep COD on its existing path. File names below identify likely change surfaces, not edits made during this audit.

| Phase / task / area | Current problem, source evidence and impact | Proposed backend, UI, DB/admin scope | Prerequisites, safety and financial controls | Acceptance and tests | Complexity / priority / deploy and rollback |
|---|---|---|---|---|---|
| 0 / P0-01 · Provider and environment contract | Gateway config, forwarder and §40 show no verified finality, retry policy or deployed callback proof. Elevated risk of stranded holds and duplicate charges. | Obtain status, expiry, redelivery, reference, refund and late-success contract; isolate sandbox credentials, rotate exposed values if confirmed; validate host routing, DB, migration and staging privacy. Config/docs only until approved. | Provider and release operator; safe DB identity, protected callbacks, suppression and staging data review. | Verify startup/identity and callback path in isolation, no secrets in builds, gate-off evidence only. | Medium / critical / do not flip gates; restore known safe profile. |
| 1 / P1-01 · Verified success path | Orchestration, evidence and settlement exist; localhost availability or redirect alone shows no verified funds applied. | Strengthen recovery messaging and callback correlation where necessary. Verify registered/guest quote, return, webhook and amount; test atomic payment, invoice, stock, result/My Orders/Admin and sales. | P0 callback and sandbox authorization. Keep separate settlement gate; no live settings. | S cases, known settlement/dedup fixtures, approved genuine sandbox then verify one payment, hold depletion, movement and outbox. | Large / critical / rollback closes new checkout and preserves evidence/jobs. |
| 2 / P2-01 · Uncertain and final outcomes | Status 2 does not establish finality; age can block stock indefinitely. | Independently improve pending/review labels and visible aged case backlog. After provider proof, add trusted adapter and reasoned failure/cancel release. Backend settlement/recovery, Admin queue and customer pages; add audit constraints if needed. | P0 finality before any release; P1 before enabling new adverse transitions. Preserve uncertain holds and separate late success. | C/F tests, duplicate/release races and no unauthorized stock or invoices; Admin role/audit coverage. | Large / critical / disable recovery independently, preserve holds and audits. |
| 3 / P3-01 · Retry lineage and recovery | Application, orchestration and settlement assume one attempt; quoted amount and hold lineage are not versioned for retry. | Add history/quote and hold revisions, unique applied winner and retry idempotency. Registered and guest recovery review view, current stock/price/delivery revalidation, explicit revised amount approval, distinct merchant reference. | P0 reference/finality, P1 payment correctness, P2 terminal proof. Dual success never applies twice. | R cases and two-tab, prior unresolved, paid, unauthorized, earlier late success and exact-cent requote tests. | Very Large / critical / keep retry flag off, leave backward-compatible schema and history. |
| 4 / P4-01 · Admin and refunds | Existing projections, disabled recovery and legacy refund require deliberate operator control. | Expose pending purchases, attempt/evidence timelines and held inventory, scoped review roles and auditable approval. Refund execution remains separate, with provider proof and capped amount. | P1–P2, refund contract, business approval for dual control. Automatically ingest/dedupe; humans decide conflicts, unresolved finality and reversals. | A/Q plus unauthorized recovery/refund, linked references and audit assertions. | Large / high / disable writes, retain read-only queue. |
| 5 / P5-01 · Communications and projections | Premature checkout notices, unwired paid outbox; dashboard, support and coupon views can mix statuses. | Gate pre-payment notices, run authorized idempotent outbox, recheck invoice send/review/warranty/delivery eligibility, customer spending/counters, promotions, financial and inventory exports. | P1 first; safe template/transport work independent of terminal provider support. Preserve COD and suppress nonproduction messages. | N/D tests, fake mail, exact once-only event and reports vs snapshots, no eligible review/fulfilment prepayment. | Large / high / disable sender, maintain durable queue and migrate reporting flags carefully. |
| 6 / P6-01 · Verification | Existing evidence is source, historical fixtures and limited runtime only. | Extend backend unit/integration/disposable MySQL and matching MariaDB, concurrency/crash, security, UI and browser fixtures. Then authorized local/staging sandbox and COD acceptance. | Depends on each feature and separate provider authorization. Do not run fixtures on active DB. | All applicable §37 cases with evidence, unresolved cases blocked, no regression or unapproved effects. | Large / critical / hold release on any failure. |
| 7 / P7-01 · Release preparation | Hosted SHA, schema, credentials, privacy and off-repo automation unverified. | Source review, secret scan, private backup/restore rehearsal, DB identity and ledger inspection, coordinated DB/backend/customer/admin deployment with gates off, smoke, acceptance, monitoring and rollback. | P6, protected staging handling, independently approved production rollout. | Verified schema and isolation, approved staging acceptance and restore exercise, alert ownership and separate production sign-off. | Medium / critical / stop writers, close sessions, retain evidence and use a coordinated restore plan. |

## 44. Risk register and release blockers

Evidence labels used below distinguish **VERIFIED SOURCE**, **VERIFIED SCHEMA**, **VERIFIED DATA**, **VERIFIED RUNTIME**, **HISTORICAL TEST**, **IMPLEMENTED BUT DISABLED**, **PARTIALLY IMPLEMENTED**, **NOT IMPLEMENTED**, **EXTERNAL DEPENDENCY**, **UNKNOWN**, and **PROPOSED**. This audit ran no payment tests, so there is no new **VERIFIED TEST** result. “Ready” is not inferred from a UI, route or row.

| ID / severity and scope | Trigger and actual evidence | Impact and likelihood | Existing mitigation / recommended mitigation / dependency / blocker |
|---|---|---|---|
| R01 High · settlement, local/staging | Gate off acknowledges accepted evidence without paying. VERIFIED SOURCE and local flag at `Backend/src/services/gatewayApplicationService.js:426` | Approval can look stalled, invoice/stock remain pending. Likely whenever success arrives with gate off. | Separate gate and evidence retention. Verify signed reprocessing and operator visibility before full acceptance; authorized provider outcome required. |
| R02 High · held inventory/recovery | Ambiguous failure, expiry or no callback; terminal service lacks wired verifier. `Backend/src/services/gatewaySettlementService.js:189`. VERIFIED DATA found five aged orders, cause/holds unclassified. | Persistent availability loss and support queue; observed aging, exact external outcomes unknown. | Fail closed. Authenticated finality, case ownership and audited release needed; blocks terminal recovery and retry. |
| R03 Critical if retry enabled without safeguards · charging | Current one-attempt guard at `Backend/src/services/gatewayOrchestrationService.js:68` prevents unsafe reattempt. | Duplicate provider charges, stock and invoice corruption under concurrent or late success. Low for current guarded path, high consequence if bypassed. | Keep blocked until winner constraint, distinct references, authenticated finality and late-success reconciliation pass. |
| R04 High · premature communications | New-order admin writes and potentially customer confirmation before success. `Backend/src/controllers/customerCheckoutController.js:1459`, `Backend/src/controllers/guestCheckoutController.js:1715`. | Confusion/support and false sales impression when mail enabled; expected for current new-order admin write. | Nonproduction email suppression. Separate provisional and paid events; wire approved once-only notices before live. |
| R05 Medium · paid email delivery | Outbox consumer exists without wired runtime sender. `Backend/src/services/gatewayPaymentOutbox.js:10`. | Paid customers may receive no appropriate receipt; duplicates possible if external transport lacks dedupe after crash. | Durable event rows; approved idempotent transport, lease/retry tests and operator alert. |
| R06 High · staging privacy/topology | Historical report of copied production data and weakened Directory Privacy. Current hosted status UNKNOWN; staging gates in `Backend/src/config/payableStagingSdkGate.js`. | Possible sensitive data exposure or callback routed to wrong database; likelihood unverified. | Review access/server isolation and actual callback route, sanitize fixtures, suppress external delivery. Blocks hosted acceptance until verified. |
| R07 High · staged migration/partial deploy | Current local ledger has 164; staged ledger/schema not queried. `Backend/scripts/staging-migrate.js`, reservation migration 164. | Missing table or incompatible release can break reservations and order progress. Conditional likelihood. | Guarded inspector, verified schema and restore dry run, coordinated assets/DB/backend. Blocks deployment pending preflight. |
| R08 Medium · recovery and diagnostics | Browser state/TTL and missing staged/public return verification. `Frontend/Customer/src/pages/PaymentResult.vue:37`; forwarder exact path. | Logout/device switch and lost query context complicate support; no financial mutation from return. | Owner-bound lookup; canonical queries and safe fallback, redacted correlations and queue metrics. |
| R09 High · financial operations/legacy refund | SDK-only refund path unavailable and provider terms/auth unknown; `Backend/src/services/gatewayRefundService.js` and financial guard. | Unsupported reversal can strand paid cancellation or cause excess credits if forced. Low under disabled dispatch, material if enabled. | Retain authorization and refund cap; verify provider contract before refund or production. |
| R10 Medium · reporting semantics | Operational counts differ from financial scopes; `Backend/src/services/salesOrderScope.js:4` and customer statistics. | Misleading counts or segmentation if data consumers treat all orders as purchases. Likely in unreviewed projections. | Card sales scope excludes unpaid cases. Review every export and separate order activity from paid sales. |

**Local:** hosted initiation was reported working; backend availability independently verified. Genuine approval, end-to-end callback receipt and settlement were not established during audit; local settlement gate is off. Recovery of terminal failure/cancellation and retry require authoritative proof and implementation. **Staging deployment:** depends on reviewed compatible diff, correct isolated server configuration and migration 164, protected data, approved callback, mail/worker suppression and rollback. **Staging acceptance:** additionally needs authorized real sandbox cases including signed evidence, atomic settlement, Admin and stock verification. **Production:** separately blocked by payment and refund contracts, late-success/retry integrity, hosted verification, permission and privacy checks, mail and reporting correctness, regression evidence and explicit approval.

## 45. Consolidated lifecycle, decisions and evidence

### Lifecycle summary

Abbreviations used in the matrix: **P/U** = operational order pending / order financial unpaid; **P/P** = operational order pending / order financial paid. **Pre** = active cart; **Consumed** = checkout/cart consumed at provisional commit; guest status recovery remains separate. **None** in a notice column means no new legitimate success event; the existing provisional checkout notification exception is noted. Rows marked proposed do not assert current status enums.

| Event | Customer / order | Payment and attempt | Invoice and hold / physical | Cart / Continue Checkout | Email / Admin | Fulfilment / sales / review |
|---|---|---|---|---|---|---|
| Checkout unsubmitted | Quote / no order | None | None / no effect | Pre / ordinary checkout | None | No / no / no |
| Order created before payment | Awaiting / P/U | pending / no attempt | draft, reserved / no deduction | Consumed / narrow unstarted flow | Provisional mail can send, new-order admin record | Blocked / excluded / if held too long |
| Session requested | Initiating or review / P/U | pending / session_requested | draft, reserved / none | Consumed / no duplicate dispatch | No paid notice / provisional record | Blocked / excluded / uncertainty possible |
| Session created | Hosted / P/U | pending / awaiting_payment | draft, reserved / none | Consumed / no second attempt | No paid notice / provisional record | Blocked / excluded / monitor |
| Awaiting completion | Pending / P/U | pending / awaiting_payment | draft, reserved / none | Consumed / status only | No paid notice / pending | Blocked / excluded / by age |
| Provider approval seen in browser | Pending until trusted backend / P/U | unchanged until settle | unchanged / none | Consumed / status only | No paid receipt yet / pending | Blocked / excluded / by evidence |
| Evidence received with gate off | Pending / P/U | pending / prior attempt state | draft, reserved / none | Consumed / status only | None / evidence retained | Blocked / excluded / eligible for supported reprocessing |
| Verified success applied | Confirmed payment / P/P | paid / confirmed | paid, consumed / deduct once | Consumed / no retry | Outbox event, worker not wired / financial view paid | Eligible for authorized approval / included once / conflict only |
| Definitively failed | Failed only after proven terminal review / P/U | failed / failed | draft, released / none | Consumed / no initiated retry today | No paid event / audited outcome | Blocked / excluded / adapter required |
| Definitive cancellation | Proposed final cancellation / unpaid | proposed cancelled transition using existing enum where applicable | draft, released only after proof / none | Consumed / future eligibility | No paid event / authorized audit | Blocked / excluded / finality required |
| Abandoned | Pending or review / P/U | pending / existing requested or awaiting | draft, reserved / none | Consumed / status only | No paid event / aged queue proposed | Blocked / excluded / as needed |
| Session expired | Expiry display if supported, financial state unresolved / P/U | pending / no automatic terminal inference | draft, reserved / none | Consumed / no blind retry | None / aged case proposed | Blocked / excluded / verify |
| Unknown outcome | Under review / P/U | pending / unknown or retained session_requested | draft, reserved / none | Consumed / no retry | None / review | Blocked / excluded / yes |
| Reconciliation required | Under review / existing financial truth | Existing payment/attempt retained | Existing balances and hold retained | Consumed / status only | No second paid notice / case | Guarded / financial scope / yes |
| Retry requested | Proposed recoverable view / unpaid | prior history unchanged | draft and revalidated eligibility / none | Consumed / future scoped review | None / audit request | Blocked / excluded / prove finality |
| Retry in progress | Proposed new hosted attempt / P/U | pending obligation, unique new attempt | draft revision, new hold / none | Consumed / no duplicate | None / history visible | Blocked / excluded / uncertain stays held |
| Retry success | Proposed confirmed payment / P/P | paid / winning attempt confirmed | existing invoice paid, winning hold consumed / once | Consumed / no more retry | one paid event / one paid event if authorized | Approval eligible / once / extra success review |
| Unexpected late success | Current review / prior financial truth | evidence retained; no unsafe mutation | no automatic hold/physical change | Consumed / block new charges | None / exception case | Hold / only applied paid winner / yes |
| Duplicate success | Exact replay no change; distinct second success future exception | Existing winner unchanged | no second deduction or invoice change | Consumed / none | No repeat paid event / reconcile distinct charge | Same original outcome / once / distinct charge yes |
| Refund requested | Existing legacy path gated / current status | verified paid obligation; pending refund separate | no paid adjustment or stock restoration yet | unchanged / not retry | No completed notice / authorized audit | Policy/guard / pending not netted silently / unresolved refund |
| Refund completed | Verified full/partial status in supported gated path | refunded or partially_refunded / confirmed attempt history preserved | refund adjustment / physical action only by approved return | unchanged / no retry | Completed notice proposed / financial audit | guard by refund state / refund reporting / exception as needed |

### Open business decisions

No irreversible decision has been made. Recommendations below are preferences for review, with dependencies called out.

| Decision | Options and trade-offs | Recommendation and blocker |
|---|---|---|
| Use existing unpaid order or new session | Existing identity minimizes migrations and support confusion; separate session simplifies counts but creates conversion/reconciliation and new FKs. | Hybrid C with one identity and explicit provisional views. Blocks retry schema selection. |
| Show pending and failed in My Orders/history | Hide reduces clutter but strands recovery; separate tab/state avoids treating them as purchases. | Show pending and failed under a separate section with status and action. Blocks UI policy only. |
| Issue order number and draft invoice before payment | Stable public reference helps support; paid-style document misleads and revisions add cost. | Keep reference and clearly marked unpaid draft, preserve version history. Accounting sign-off before revision implementation. |
| Change products, quantity and delivery details | Editable purchase improves recovery but changes price, stock allocation, shipping and taxable invoice. Immutable snapshot simplifies proof but may force fresh purchase. | Restrict edits initially; permit reviewed revision only after finality and reconfirmation. Blocks expanded retry scope. |
| Switch card to COD | Retains customer but changes fee, risk and inventory semantics; earlier success may conflict. | No automatic conversion. Separate business approval and safe replacement/link rule needed. |
| Price retention and changed amount | Lock original amount may preserve expectation but creates expired promo or oversell risk. Repricing protects current rules but needs explicit consent. | Requote, clearly show old/new amount and require confirmation; no silent increase or discount renewal. |
| Visibility lifetime and unresolved stock | Fixed expiry reduces clutter but may strand evidence; perpetual holds harm inventory. | Time-box customer visibility independent of financial/audit retention; escalate aged holds rather than blind release. Finality blocks release. |
| Email and admin event policy | Every event creates noise and duplicate risk; paid, terminal and actionable exceptions are clearer. | Paid receipt once, no successful order notice while unpaid, optional reviews/failure updates and actionable admin cases. Blocks final communication templates. |
| Additional approvals and duplicate payments | Single operator is faster; dual approval on financial exceptions improves audit and reduces misuse. | Require separate authorization for amount mismatch, late success and reversals; specify SLA and authorized refund process. |
| Historical unpaid orders | Migrate all blindly or stage verified records and hold exceptions. | Classify only from verified evidence; reconcile aging separately, no inferential backfill. Blocks broad data migration. |
| Refund effect on order and invoice | Automatic cancellation/restock can misstate finances/inventory; explicit refund adjustment preserves history. | Keep financial refund, operational cancellation and warehouse return separate, pending provider contract and accounting approvals. |

### Evidence index and limits

Earlier sections, Appendix A working tree, Appendix B schema/aggregates and the per-file source test catalogue form the detailed evidence base. The following index gives review entry points and explains why each matters.

| Module | Repository-relative entry points and relevance |
|---|---|
| Customer frontend | `Frontend/Customer/src/pages/ProductDetails.vue` configured pricing; `Frontend/Customer/src/pages/Checkout.vue` quote and handoff; `Frontend/Customer/src/pages/PaymentResult.vue:37` authorized status; `Frontend/Customer/src/pages/account/MyOrders.vue:90` status action. |
| Admin frontend | `Frontend/Admin/src/pages/sales/Orders.vue` and `Frontend/Admin/src/pages/sales/OrderDetails.vue` operational/customer display; `Frontend/Admin/src/api/gatewayAdminApi.test.mjs` admin transport contract. |
| Controllers and routes | `Backend/src/controllers/customerCheckoutController.js:477,914` registered paths; `Backend/src/controllers/guestCheckoutController.js:829,1119` guest paths; `Backend/src/routes/gatewayApplicationRoutes.js:162` callback; `Backend/src/routes/gatewayAdminRoutes.js` authenticated recovery; `Backend/src/controllers/orderStatusController.js:318` and `Backend/src/controllers/deliveryController.js:474` financial guard calls. |
| Gateway services | `Backend/src/services/gatewayOrchestrationService.js:68` attempt reservation; `Backend/src/services/gatewayApplicationService.js:426` ingest/gate; `Backend/src/services/gatewaySettlementService.js:189,211` terminal/success operations; `Backend/src/services/gatewayStockReservationService.js:47,203` consume/release; `Backend/src/services/gatewayInvoiceSettlement.js` balances and outbox; `Backend/src/services/gatewayRecoveryService.js` scoped recovery. |
| SDK/security/config | `Backend/src/config/payableConfig.js`, `Backend/src/config/payableSandboxGate.js`, `Backend/src/config/payableSandboxSettlementGate.js`, `Backend/src/config/payableStagingSdkGate.js` approved activation. `Backend/src/middleware/customerAuthMiddleware.js` customer authentication. `Backend/src/services/payableSdkService.js`, `Backend/src/services/payableWebhookParser.js` and `Backend/src/services/payableSignatureService.js` transport/data integrity. |
| Models and migrations | `Backend/src/models/GatewayPaymentAttempt.js`, `Backend/src/models/Order.js`, `Backend/src/models/Payment.js`, `Backend/src/models/Invoice.js`; `Backend/src/migrations/20261210180000-create-gateway-lifecycle.js` attempt keys, `Backend/src/migrations/20261210190000-create-gateway-payment-evidence.js` evidence dedupe, `Backend/src/migrations/20261212143000-create-order-stock-reservations.js` tracked holds. See Appendix B for physical schema. |
| Workers, mail, notifications and reports | `Backend/src/services/emailService.js` inline templates; `Backend/src/controllers/adminNotificationController.js` staff event fanout; `Backend/src/services/gatewayPaymentOutbox.js:10` durable consumer primitive; `Backend/scripts/review-email.js` and `Backend/scripts/warranty-mail.js` unrelated queues; `Backend/src/services/salesOrderScope.js:4`, `Backend/src/services/reportService.js`, `Backend/src/services/productReportService.js`, `Backend/src/services/paymentReportService.js` distinct financial views. |
| Tests, scripts and deployment | `Backend/src/tests/gatewaySettlement.mysql.test.js` disposable transaction and race cases; `Frontend/Customer/tests/stagingSdk-browser.test.mjs` fixture handoff; `Backend/scripts/run-gateway-disposable-mysql.sh` isolated suite; `Backend/scripts/payable-sandbox-webhook.cjs` narrow forwarder; `Backend/scripts/staging-migrate.js` guarded migration; `Frontend/stagingBuild.mjs`, `Frontend/verifyStagingBuild.mjs`, `.cpanel.yml` build and release boundaries. |
| Documentation | `docs/PAYABLE_LOCAL_DEVELOPMENT.md`, `docs/PAYABLE_STAGING_SDK.md`, `docs/PAYABLE_PAYMENT_LIFECYCLE_FIX_REPORT.md` historical implementation/runbook context. |

Scope limits: no hosted server, credential validation, tunnel probe, real provider session, approved payment, callback, refund, browser financial flow or acceptance case was executed by the auditor. Runtime figures are bounded to recorded local read-only observations and requester/prior evidence explicitly labeled. Deployed staging configuration, MariaDB compatibility, provider finality and public callback routing remain unverified. No formal PCI or security certification is implied.

## Appendix A. Pre-audit working tree

```text
## fix/payable-payment-lifecycle...origin/fix/payable-payment-lifecycle
 M Backend/.env.example
 M Backend/package.json
 M Backend/scripts/run-gateway-disposable-mysql.sh
 M Backend/scripts/staging-migrate.js
 M Backend/src/app.js
 M Backend/src/config/payableConfig.js
 M Backend/src/config/payableSandboxGate.js
 M Backend/src/config/paymentAvailability.js
 M Backend/src/config/stagingEnvironment.js
 M Backend/src/controllers/customerCheckoutController.js
 M Backend/src/controllers/dashboardController.js
 M Backend/src/controllers/guestCheckoutController.js
 M Backend/src/controllers/inventoryLocationController.js
 M Backend/src/controllers/inventoryStockController.js
 M Backend/src/controllers/inventoryStockMovementController.js
 M Backend/src/routes/gatewayAdminRoutes.js
 M Backend/src/services/gatewayAdminService.js
 M Backend/src/services/gatewayApplicationService.js
 M Backend/src/services/gatewayOrchestrationService.js
 M Backend/src/services/gatewayPaymentEvidenceService.js
 M Backend/src/services/gatewayRouterFactory.js
 M Backend/src/services/gatewaySettlementService.js
 M Backend/src/services/gatewayStockReservationService.js
 M Backend/src/services/payableSdkService.js
 M Backend/src/services/productReportService.js
 M Backend/src/services/reportService.js
 M Backend/src/tests/customerCheckoutController.variant.test.js
 M Backend/src/tests/gatewayAdmin.test.js
 M Backend/src/tests/gatewaySettlement.mysql.test.js
 M Backend/src/tests/payableStagingSdk.test.js
 M Backend/src/tests/reportSales.mysql.test.js
 M Backend/src/tests/stagingExternalIntegrations.test.js
 M Backend/src/tests/stagingMigrationRunner.test.js
 M Backend/src/tests/variantCartReview.test.js
 M Frontend/Admin/src/pages/sales/OrderDetails.vue
 M Frontend/Admin/src/pages/sales/Orders.vue
 M Frontend/Customer/public/sitemap.xml
 M Frontend/Customer/src/config/paymentAvailability.js
 M Frontend/Customer/src/pages/Checkout.vue
 M Frontend/Customer/src/pages/ProductDetails.vue
 M Frontend/Customer/src/pages/account/MyOrders.vue
 M Frontend/Customer/src/services/gatewayPayment.js
 M Frontend/Customer/src/services/gatewayPayment.test.mjs
 M Frontend/Customer/tests/stagingSdk-browser.test.mjs
?? Backend/src/services/salesOrderScope.js
?? Backend/src/tests/fixtures/localPayableSandbox.js
?? docs/PAYABLE_CARD_LIFECYCLE_AUDIT.md
?? docs/PAYABLE_LOCAL_DEVELOPMENT.md
?? docs/PAYABLE_PAYMENT_LIFECYCLE_FIX_REPORT.md
?? docs/PAYable_SANDBOX_ACCEPTANCE_CHECKLIST.md
?? docs/SOUTH_WEST_FINAL_HANDOVER.md
?? docs/Standard_Specifications_Review.xlsx
```

## Appendix B. Local database evidence

- Verified loopback south_west on port 3306; source is the local Homebrew MySQL server.
- Migration ledger {"applied":164,"newest":"20261212143000-create-order-stock-reservations.js","reservation_migration":"1"}
- Paid orders without a paid payment: 0
- Paid card payments without confirmed attempt: 0
- Failed card payments with consumed stock: 0
- Unpaid card orders with paid invoice: 0
- Cancelled orders with active reservations: 0
- Orders with multiple confirmed attempts: 0
- Duplicate provider transaction reference groups: 0
- Card payments with amount differing from order: 0
- Orphaned payments: 0
- Operationally pending and financially unpaid card orders older than 24 hours: 5

The 24-hour count is an operational aging signal. It does not establish how many provider sessions are active, settled externally or safe to release. Zero anomaly counts apply only to the queries run on this local snapshot.

### `SequelizeMeta`

Column type, nullability and default

- `name` · `varchar(255)` · required · default `NULL or unspecified`

Indexes · `name(name)` unique · `PRIMARY(name)` unique

Foreign keys · none recorded

### `admin_notifications`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `user_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `type` · `varchar(100)` · required · default `NULL or unspecified`
- `title` · `varchar(200)` · required · default `NULL or unspecified`
- `message` · `text` · required · default `NULL or unspecified`
- `reference_type` · `varchar(100)` · nullable · default `NULL or unspecified`
- `reference_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `is_read` · `tinyint(1)` · required · default `0`
- `read_at` · `datetime` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `is_dismissed` · `tinyint(1)` · required · default `0`

Indexes · `admin_notifications_reference_type_reference_id(reference_type,reference_id)` · `admin_notifications_user_id_is_dismissed_created_at(user_id,is_dismissed,created_at)` · `admin_notifications_user_id_is_read(user_id,is_read)` · `PRIMARY(id)` unique

Foreign keys · `user_id → users.id`

### `audit_logs`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `user_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `action` · `varchar(100)` · required · default `NULL or unspecified`
- `module` · `varchar(100)` · required · default `NULL or unspecified`
- `entity_type` · `varchar(100)` · nullable · default `NULL or unspecified`
- `entity_id` · `varchar(100)` · nullable · default `NULL or unspecified`
- `description` · `varchar(500)` · nullable · default `NULL or unspecified`
- `old_values` · `longtext` · nullable · default `NULL or unspecified`
- `new_values` · `longtext` · nullable · default `NULL or unspecified`
- `ip_address` · `varchar(45)` · nullable · default `NULL or unspecified`
- `user_agent` · `varchar(500)` · nullable · default `NULL or unspecified`
- `request_id` · `varchar(100)` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED

Indexes · `idx_audit_logs_action_created(action,created_at)` · `idx_audit_logs_entity(entity_type,entity_id)` · `idx_audit_logs_module_created(module,created_at)` · `idx_audit_logs_user_created(user_id,created_at)` · `PRIMARY(id)` unique

Foreign keys · `user_id → users.id`

### `cart_items`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `cart_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `item_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `quantity` · `int unsigned` · required · default `1`
- `unit_price` · `decimal(15,2)` · required · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `variant_id` · `bigint unsigned` · nullable · default `NULL or unspecified`

Indexes · `cart_items_cart_id_idx(cart_id)` · `cart_items_cart_variant_unique_idx(cart_id,variant_id)` unique · `cart_items_item_id(item_id)` · `cart_items_variant_id_idx(variant_id)` · `PRIMARY(id)` unique

Foreign keys · `cart_id → carts.id` · `item_id → items.id` · `variant_id → item_variants.id`

### `carts`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `customer_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `status` · `enum('active','converted','abandoned','expired')` · required · default `active`
- `expires_at` · `datetime` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP

Indexes · `carts_customer_id(customer_id)` · `carts_status(status)` · `PRIMARY(id)` unique

Foreign keys · `customer_id → customers.id`

### `customer_addresses`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `customer_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `address_type` · `varchar(30)` · required · default `home`
- `recipient_name` · `varchar(200)` · required · default `NULL or unspecified`
- `phone` · `varchar(30)` · required · default `NULL or unspecified`
- `address_line_1` · `varchar(255)` · required · default `NULL or unspecified`
- `address_line_2` · `varchar(255)` · nullable · default `NULL or unspecified`
- `city` · `varchar(100)` · required · default `NULL or unspecified`
- `state` · `varchar(100)` · nullable · default `NULL or unspecified`
- `postal_code` · `varchar(20)` · nullable · default `NULL or unspecified`
- `country` · `varchar(100)` · required · default `Sri Lanka`
- `is_default` · `tinyint(1)` · required · default `0`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `district_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `area_id` · `bigint unsigned` · required · default `NULL or unspecified`

Indexes · `customer_id(customer_id)` · `fk_customer_addresses_area(area_id)` · `fk_customer_addresses_district(district_id)` · `PRIMARY(id)` unique

Foreign keys · `area_id → delivery_areas.id` · `customer_id → customers.id` · `district_id → delivery_districts.id`

### `customer_checkout_sessions`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `customer_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `token_hash` · `char(64)` · required · default `NULL or unspecified`
- `item_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `variant_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `quantity` · `int unsigned` · required · default `NULL or unspecified`
- `expires_at` · `datetime` · required · default `NULL or unspecified`
- `consumed_at` · `datetime` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED

Indexes · `idx_checkout_sessions_customer(customer_id)` · `idx_checkout_sessions_expiry(expires_at)` · `item_id(item_id)` · `PRIMARY(id)` unique · `token_hash(token_hash)` unique · `variant_id(variant_id)`

Foreign keys · `customer_id → customers.id` · `item_id → items.id` · `variant_id → item_variants.id` · `variant_id → item_variants.id`

### `customer_sessions`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `customer_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `token_hash` · `char(64)` · required · default `NULL or unspecified`
- `expires_at` · `datetime` · required · default `NULL or unspecified`
- `revoked_at` · `datetime` · nullable · default `NULL or unspecified`
- `ip_address` · `varchar(45)` · nullable · default `NULL or unspecified`
- `user_agent` · `varchar(500)` · nullable · default `NULL or unspecified`
- `session_uuid` · `char(36)` · required · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP

Indexes · `idx_customer_sessions_customer_id(customer_id)` · `idx_customer_sessions_expiry(expires_at)` · `PRIMARY(id)` unique · `uq_customer_sessions_session_uuid(session_uuid)` unique · `uq_customer_sessions_token_hash(token_hash)` unique

Foreign keys · `customer_id → customers.id`

### `customers`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `customer_code` · `varchar(50)` · required · default `NULL or unspecified`
- `first_name` · `varchar(100)` · required · default `NULL or unspecified`
- `last_name` · `varchar(100)` · required · default `NULL or unspecified`
- `email` · `varchar(255)` · nullable · default `NULL or unspecified`
- `phone` · `varchar(30)` · nullable · default `NULL or unspecified`
- `is_active` · `tinyint(1)` · required · default `1`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `google_id` · `varchar(255)` · nullable · default `NULL or unspecified`
- `password_hash` · `varchar(255)` · nullable · default `NULL or unspecified`
- `email_verified_at` · `datetime` · nullable · default `NULL or unspecified`
- `phone_verified_at` · `datetime` · nullable · default `NULL or unspecified`

Indexes · `customer_code(customer_code)` unique · `google_id(google_id)` unique · `PRIMARY(id)` unique · `uq_customers_email(email)` unique

Foreign keys · none recorded

### `deliveries`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `delivery_reference` · `varchar(100)` · required · default `NULL or unspecified`
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `delivery_method` · `enum('standard','express','pickup','courier')` · required · default `standard`
- `delivery_status` · `enum('pending','processing','ready_for_dispatch','dispatched','in_transit','out_for_delivery','delivered','failed','cancelled','returned')` · required · default `pending`
- `recipient_name` · `varchar(150)` · required · default `NULL or unspecified`
- `recipient_phone` · `varchar(30)` · nullable · default `NULL or unspecified`
- `address_line_1` · `varchar(255)` · required · default `NULL or unspecified`
- `address_line_2` · `varchar(255)` · nullable · default `NULL or unspecified`
- `city` · `varchar(100)` · required · default `NULL or unspecified`
- `state` · `varchar(100)` · nullable · default `NULL or unspecified`
- `postal_code` · `varchar(20)` · nullable · default `NULL or unspecified`
- `country` · `varchar(100)` · required · default `NULL or unspecified`
- `delivery_charge` · `decimal(15,2)` · required · default `0.00`
- `tracking_number` · `varchar(150)` · nullable · default `NULL or unspecified`
- `courier_name` · `varchar(150)` · nullable · default `NULL or unspecified`
- `expected_delivery_date` · `datetime` · nullable · default `NULL or unspecified`
- `dispatched_at` · `datetime` · nullable · default `NULL or unspecified`
- `delivered_at` · `datetime` · nullable · default `NULL or unspecified`
- `notes` · `text` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `tracking_url` · `varchar(2048)` · nullable · default `NULL or unspecified`

Indexes · `deliveries_delivery_status(delivery_status)` · `deliveries_order_id(order_id)` · `deliveries_tracking_number(tracking_number)` · `delivery_reference(delivery_reference)` unique · `PRIMARY(id)` unique

Foreign keys · `order_id → orders.id`

### `gateway_invoice_refund_adjustments`

Column type, nullability and default

- `refund_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `invoice_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `amount` · `decimal(15,2)` · required · default `NULL or unspecified`
- `created_at` · `datetime(3)` · required · default `CURRENT_TIMESTAMP(3)` · DEFAULT_GENERATED

Indexes · `invoice_id(invoice_id)` · `PRIMARY(refund_id)` unique

Foreign keys · `invoice_id → invoices.id` · `refund_id → gateway_refunds.id`

### `gateway_payment_attempts`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `payment_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `provider` · `varchar(32)` · required · default `NULL or unspecified`
- `environment` · `enum('sandbox','live')` · required · default `NULL or unspecified`
- `merchant_invoice_ref` · `varchar(100)` · required · default `NULL or unspecified`
- `provider_order_id` · `varchar(150)` · nullable · default `NULL or unspecified`
- `provider_transaction_id` · `varchar(150)` · nullable · default `NULL or unspecified`
- `expected_amount` · `decimal(15,2)` · required · default `NULL or unspecified`
- `currency` · `char(3)` · required · default `NULL or unspecified`
- `status` · `enum('created','session_requested','awaiting_payment','confirmed','failed','cancelled','expired','unknown')` · required · default `NULL or unspecified`
- `session_expires_at` · `datetime(3)` · nullable · default `NULL or unspecified`
- `last_reconciled_at` · `datetime(3)` · nullable · default `NULL or unspecified`
- `error_code` · `varchar(32)` · nullable · default `NULL or unspecified`
- `created_at` · `datetime(3)` · required · default `NULL or unspecified`
- `updated_at` · `datetime(3)` · required · default `NULL or unspecified`
- `blocking_payment_id` · `bigint unsigned` · nullable · default `NULL or unspecified` · STORED GENERATED
- `provenance` · `enum('synthetic_test','payable_sdk_sandbox','legacy_unknown','live_provider')` · required · default `legacy_unknown`

Indexes · `ix_gateway_reconcile(environment,status,last_reconciled_at)` · `merchant_invoice_ref(merchant_invoice_ref)` unique · `order_id(order_id)` · `payment_id(payment_id)` · `PRIMARY(id)` unique · `uq_gateway_attempt_scope(id,provider,environment)` unique · `uq_gateway_blocking_payment(environment,blocking_payment_id)` unique · `uq_gateway_order_ref(provider,environment,provider_order_id)` unique · `uq_gateway_transaction(provider,environment,provider_transaction_id)` unique

Foreign keys · `order_id → orders.id` · `payment_id → payments.id`

### `gateway_payment_evidence`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `provider` · `varchar(32)` · required · default `NULL or unspecified`
- `environment` · `enum('sandbox','live')` · required · default `NULL or unspecified`
- `event_digest` · `char(64)` · required · default `NULL or unspecified`
- `merchant_invoice_ref` · `varchar(100)` · required · default `NULL or unspecified`
- `provider_order_id` · `varchar(150)` · required · default `NULL or unspecified`
- `provider_transaction_id` · `varchar(150)` · required · default `NULL or unspecified`
- `signed_amount` · `varchar(64)` · required · default `NULL or unspecified`
- `currency` · `char(3)` · required · default `NULL or unspecified`
- `signed_status_code` · `varchar(32)` · required · default `NULL or unspecified`
- `signed_merchant_key` · `varchar(512)` · required · default `NULL or unspecified`
- `signed_check_value` · `char(128)` · required · default `NULL or unspecified`
- `status` · `enum('needs_reconciliation','settled')` · required · default `needs_reconciliation`
- `created_at` · `datetime(3)` · required · default `CURRENT_TIMESTAMP(3)` · DEFAULT_GENERATED

Indexes · `ix_payment_evidence_invoice(provider,environment,merchant_invoice_ref)` · `ix_payment_evidence_queue(environment,status,created_at)` · `PRIMARY(id)` unique · `uq_payment_evidence(provider,environment,event_digest)` unique

Foreign keys · none recorded

### `gateway_payment_outbox`

Column type, nullability and default

- `payment_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `invoice_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `status` · `enum('pending','processing','sent','failed')` · required · default `pending`
- `available_at` · `datetime(3)` · required · default `CURRENT_TIMESTAMP(3)` · DEFAULT_GENERATED
- `claim_token` · `char(36)` · nullable · default `NULL or unspecified`
- `sent_at` · `datetime(3)` · nullable · default `NULL or unspecified`
- `attempts` · `int unsigned` · required · default `0`

Indexes · `invoice_id(invoice_id)` unique · `ix_gateway_outbox_ready(status,available_at)` · `PRIMARY(payment_id)` unique

Foreign keys · `invoice_id → invoices.id` · `payment_id → payments.id`

### `gateway_payment_recovery_audit`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `provider` · `varchar(32)` · required · default `NULL or unspecified`
- `environment` · `enum('sandbox','live')` · required · default `NULL or unspecified`
- `event_digest` · `char(64)` · required · default `NULL or unspecified`
- `admin_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `status` · `enum('processing','settled','needs_reconciliation','failed')` · required · default `NULL or unspecified`
- `result_code` · `varchar(64)` · nullable · default `NULL or unspecified`
- `created_at` · `datetime(3)` · required · default `NULL or unspecified`
- `updated_at` · `datetime(3)` · required · default `NULL or unspecified`

Indexes · `ix_gateway_recovery_admin(admin_id,created_at)` · `ix_gateway_recovery_rate_limit(provider,environment,event_digest,created_at)` · `PRIMARY(id)` unique

Foreign keys · `environment → gateway_payment_evidence.environment` · `event_digest → gateway_payment_evidence.event_digest` · `provider → gateway_payment_evidence.provider`

### `gateway_reconciliation`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `provider` · `varchar(32)` · required · default `NULL or unspecified`
- `environment` · `enum('sandbox','live')` · required · default `NULL or unspecified`
- `evidence_kind` · `enum('payment','refund')` · required · default `NULL or unspecified`
- `event_digest` · `char(64)` · required · default `NULL or unspecified`
- `reason_code` · `varchar(64)` · required · default `NULL or unspecified`
- `created_at` · `datetime(3)` · required · default `NULL or unspecified`
- `last_seen_at` · `datetime(3)` · required · default `NULL or unspecified`

Indexes · `ix_gateway_reconciliation_queue(provider,environment,last_seen_at,id)` · `PRIMARY(id)` unique · `uq_gateway_reconciliation_reason(provider,environment,evidence_kind,event_digest,reason_code)` unique

Foreign keys · none recorded

### `gateway_recovery_tokens`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `token_hash` · `char(64)` · required · default `NULL or unspecified`
- `created_at` · `datetime(3)` · required · default `NULL or unspecified`
- `expires_at` · `datetime(3)` · required · default `NULL or unspecified`
- `revoked_at` · `datetime(3)` · nullable · default `NULL or unspecified`

Indexes · `idx_gateway_recovery_expiry(expires_at)` · `idx_gateway_recovery_order(order_id)` · `PRIMARY(id)` unique · `uq_gateway_recovery_hash(token_hash)` unique

Foreign keys · `order_id → orders.id`

### `gateway_refund_evidence`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `provider` · `varchar(32)` · required · default `NULL or unspecified`
- `environment` · `enum('sandbox','live')` · required · default `NULL or unspecified`
- `event_digest` · `char(64)` · required · default `NULL or unspecified`
- `provider_order_id` · `varchar(150)` · required · default `NULL or unspecified`
- `provider_refund_transaction_id` · `varchar(150)` · required · default `NULL or unspecified`
- `signed_check_value` · `char(128)` · required · default `NULL or unspecified`
- `status` · `enum('needs_reconciliation','reviewed')` · required · default `needs_reconciliation`
- `created_at` · `datetime(3)` · required · default `CURRENT_TIMESTAMP(3)` · DEFAULT_GENERATED

Indexes · `ix_refund_evidence_order(provider,environment,provider_order_id)` · `ix_refund_evidence_queue(environment,status,created_at)` · `PRIMARY(id)` unique · `uq_refund_evidence(provider,environment,event_digest)` unique

Foreign keys · none recorded

### `gateway_refunds`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `attempt_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `provider` · `varchar(32)` · required · default `NULL or unspecified`
- `environment` · `enum('sandbox','live')` · required · default `NULL or unspecified`
- `refund_ref` · `varchar(100)` · required · default `NULL or unspecified`
- `amount` · `decimal(15,2)` · required · default `NULL or unspecified`
- `status` · `enum('pending','unknown','completed','failed','cancelled')` · required · default `NULL or unspecified`
- `provider_refund_transaction_id` · `varchar(150)` · nullable · default `NULL or unspecified`
- `created_at` · `datetime(3)` · required · default `NULL or unspecified`
- `updated_at` · `datetime(3)` · required · default `NULL or unspecified`

Indexes · `attempt_id(attempt_id,provider,environment)` · `ix_gateway_refund_balance(attempt_id,status)` · `PRIMARY(id)` unique · `refund_ref(refund_ref)` unique · `uq_gateway_refund_attempt(id,attempt_id)` unique · `uq_gateway_refund_tx(provider,environment,provider_refund_transaction_id)` unique

Foreign keys · `attempt_id → gateway_payment_attempts.id` · `environment → gateway_payment_attempts.environment` · `provider → gateway_payment_attempts.provider`

### `gateway_webhook_events`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `provider` · `varchar(32)` · required · default `NULL or unspecified`
- `environment` · `enum('sandbox','live')` · required · default `NULL or unspecified`
- `event_kind` · `enum('payment','refund')` · required · default `NULL or unspecified`
- `event_digest` · `char(64)` · required · default `NULL or unspecified`
- `attempt_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `refund_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `status` · `enum('needs_reconciliation','reviewed')` · required · default `NULL or unspecified`
- `created_at` · `datetime(3)` · required · default `NULL or unspecified`
- `updated_at` · `datetime(3)` · required · default `NULL or unspecified`

Indexes · `attempt_id(attempt_id,provider,environment)` · `ix_gateway_event_queue(environment,status,created_at)` · `PRIMARY(id)` unique · `refund_id(refund_id,attempt_id)` · `uq_gateway_event(provider,environment,event_kind,event_digest)` unique

Foreign keys · `attempt_id → gateway_payment_attempts.id` · `attempt_id → gateway_refunds.attempt_id` · `environment → gateway_payment_attempts.environment` · `provider → gateway_payment_attempts.provider` · `refund_id → gateway_refunds.id`

### `guest_checkout_idempotency`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `guest_checkout_session_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `idempotency_key` · `varchar(100)` · required · default `NULL or unspecified`
- `request_hash` · `char(64)` · required · default `NULL or unspecified`
- `order_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `NULL or unspecified`
- `updated_at` · `datetime` · required · default `NULL or unspecified`

Indexes · `idx_guest_checkout_idempotency_order(order_id)` · `PRIMARY(id)` unique · `uq_guest_checkout_idempotency_session_key(guest_checkout_session_id,idempotency_key)` unique

Foreign keys · `guest_checkout_session_id → guest_checkout_sessions.id`

### `guest_checkout_sessions`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `token_hash` · `char(64)` · required · default `NULL or unspecified`
- `cart_items` · `longtext` · required · default `NULL or unspecified`
- `expires_at` · `datetime` · required · default `NULL or unspecified`
- `consumed_at` · `datetime` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `NULL or unspecified`
- `updated_at` · `datetime` · required · default `NULL or unspecified`

Indexes · `idx_guest_checkout_sessions_expiry(expires_at)` · `PRIMARY(id)` unique · `token_hash(token_hash)` unique

Foreign keys · none recorded

### `inventory_stock`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `item_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `location_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `quantity_on_hand` · `decimal(15,3)` · required · default `0.000`
- `quantity_reserved` · `decimal(15,3)` · required · default `0.000`
- `reorder_level` · `decimal(15,3)` · required · default `0.000`
- `reorder_quantity` · `decimal(15,3)` · required · default `0.000`
- `is_active` · `tinyint(1)` · required · default `1`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `variant_id` · `bigint unsigned` · nullable · default `NULL or unspecified`

Indexes · `inventory_stock_item_id_idx(item_id)` · `inventory_stock_variant_id_idx(variant_id)` · `inventory_stock_variant_location_unique_idx(variant_id,location_id)` unique · `location_id(location_id)` · `PRIMARY(id)` unique

Foreign keys · `item_id → items.id` · `location_id → inventory_locations.id` · `variant_id → item_variants.id`

### `inventory_stock_movements`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `item_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `location_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `movement_type` · `enum('purchase','goods_receipt','sale','customer_return','supplier_return','adjustment','transfer_in','transfer_out')` · required · default `NULL or unspecified`
- `quantity` · `decimal(15,3)` · required · default `NULL or unspecified`
- `reference_type` · `varchar(50)` · nullable · default `NULL or unspecified`
- `reference_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `notes` · `text` · nullable · default `NULL or unspecified`
- `created_by` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `variant_id` · `bigint unsigned` · nullable · default `NULL or unspecified`

Indexes · `created_by(created_by)` · `inventory_stock_movements_item_id_location_id(item_id,location_id)` · `inventory_stock_movements_movement_type(movement_type)` · `inventory_stock_movements_reference_type_reference_id(reference_type,reference_id)` · `inventory_stock_movements_variant_id_idx(variant_id)` · `location_id(location_id)` · `PRIMARY(id)` unique

Foreign keys · `created_by → users.id` · `item_id → items.id` · `location_id → inventory_locations.id` · `variant_id → item_variants.id`

### `invoices`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `invoice_number` · `varchar(100)` · required · default `NULL or unspecified`
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `customer_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `invoice_date` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `due_date` · `datetime` · nullable · default `NULL or unspecified`
- `status` · `enum('draft','issued','partially_paid','paid','overdue','cancelled','refunded')` · required · default `draft`
- `subtotal` · `decimal(15,2)` · required · default `0.00`
- `discount_amount` · `decimal(15,2)` · required · default `0.00`
- `tax_amount` · `decimal(15,2)` · required · default `0.00`
- `shipping_amount` · `decimal(15,2)` · required · default `0.00`
- `total_amount` · `decimal(15,2)` · required · default `0.00`
- `paid_amount` · `decimal(15,2)` · required · default `0.00`
- `balance_amount` · `decimal(15,2)` · required · default `0.00`
- `notes` · `text` · nullable · default `NULL or unspecified`
- `created_by` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `final_email_status` · `enum('sending','sent','failed')` · nullable · default `NULL or unspecified`
- `final_email_claimed_at` · `datetime` · nullable · default `NULL or unspecified`
- `final_email_sent_at` · `datetime` · nullable · default `NULL or unspecified`
- `final_email_attempts` · `int unsigned` · required · default `0`
- `final_email_last_error` · `varchar(500)` · nullable · default `NULL or unspecified`

Indexes · `created_by(created_by)` · `idx_invoices_final_email_status(final_email_status)` · `invoice_number(invoice_number)` unique · `invoices_customer_id(customer_id)` · `invoices_invoice_date(invoice_date)` · `invoices_order_id(order_id)` · `invoices_status(status)` · `PRIMARY(id)` unique

Foreign keys · `created_by → users.id` · `customer_id → customers.id` · `order_id → orders.id`

### `notifications`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `customer_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `type` · `varchar(100)` · required · default `NULL or unspecified`
- `title` · `varchar(200)` · required · default `NULL or unspecified`
- `message` · `text` · required · default `NULL or unspecified`
- `reference_type` · `varchar(100)` · nullable · default `NULL or unspecified`
- `reference_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `is_read` · `tinyint(1)` · required · default `0`
- `read_at` · `datetime` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP

Indexes · `notifications_customer_id(customer_id)` · `notifications_customer_id_is_read(customer_id,is_read)` · `notifications_reference_type_reference_id(reference_type,reference_id)` · `PRIMARY(id)` unique

Foreign keys · `customer_id → customers.id`

### `order_addresses`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `address_type` · `enum('billing','shipping')` · required · default `NULL or unspecified`
- `recipient_name` · `varchar(150)` · required · default `NULL or unspecified`
- `phone` · `varchar(30)` · nullable · default `NULL or unspecified`
- `address_line_1` · `varchar(255)` · required · default `NULL or unspecified`
- `address_line_2` · `varchar(255)` · nullable · default `NULL or unspecified`
- `city` · `varchar(100)` · required · default `NULL or unspecified`
- `state` · `varchar(100)` · nullable · default `NULL or unspecified`
- `postal_code` · `varchar(20)` · nullable · default `NULL or unspecified`
- `country` · `varchar(100)` · required · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `district_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `area_id` · `bigint unsigned` · nullable · default `NULL or unspecified`

Indexes · `idx_order_addresses_area_id(area_id)` · `idx_order_addresses_district_id(district_id)` · `order_addresses_order_id(order_id)` · `order_addresses_order_id_address_type(order_id,address_type)` unique · `PRIMARY(id)` unique

Foreign keys · `area_id → delivery_areas.id` · `district_id → delivery_districts.id` · `order_id → orders.id`

### `order_items`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `item_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `quantity` · `decimal(15,3)` · required · default `NULL or unspecified`
- `unit_price` · `decimal(15,2)` · required · default `NULL or unspecified`
- `discount_amount` · `decimal(15,2)` · required · default `0.00`
- `tax_amount` · `decimal(15,2)` · required · default `0.00`
- `line_total` · `decimal(15,2)` · required · default `0.00`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `variant_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `discount_percentage_mode` · `tinyint(1)` · required · default `0`
- `discount_percentage` · `decimal(5,2)` · required · default `0.00`

Indexes · `order_items_item_id(item_id)` · `order_items_order_id(order_id)` · `order_items_variant_id_idx(variant_id)` · `PRIMARY(id)` unique

Foreign keys · `item_id → items.id` · `order_id → orders.id` · `variant_id → item_variants.id`

### `order_promotions`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `promotion_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `promotion_code` · `varchar(100)` · required · default `NULL or unspecified`
- `discount_amount` · `decimal(15,2)` · required · default `0.00`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `customer_id` · `bigint unsigned` · nullable · default `NULL or unspecified`

Indexes · `customer_id(customer_id)` · `order_promotions_order_id(order_id)` · `order_promotions_order_id_promotion_id(order_id,promotion_id)` unique · `order_promotions_promotion_id(promotion_id)` · `PRIMARY(id)` unique · `uq_order_promotions_promotion_customer(promotion_id,customer_id)` unique

Foreign keys · `customer_id → customers.id` · `customer_id → customers.id` · `order_id → orders.id` · `promotion_id → promotions.id`

### `order_stock_reservations`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `stock_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `quantity` · `decimal(15,3)` · required · default `NULL or unspecified`
- `status` · `enum('reserved','consumed','released')` · required · default `reserved`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP

Indexes · `ix_stock_status(stock_id,status)` · `PRIMARY(id)` unique · `uq_order_stock(order_id,stock_id)` unique

Foreign keys · `order_id → orders.id` · `stock_id → inventory_stock.id`

### `orders`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `order_number` · `varchar(50)` · required · default `NULL or unspecified`
- `customer_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `customer_email` · `varchar(255)` · nullable · default `NULL or unspecified`
- `order_date` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `order_type` · `enum('online','pos','manual')` · required · default `online`
- `status` · `enum('pending','confirmed','processing','partially_shipped','shipped','delivered','cancelled','returned')` · required · default `pending`
- `payment_status` · `enum('unpaid','partially_paid','paid','refunded','partially_refunded')` · required · default `unpaid`
- `fulfillment_status` · `enum('unfulfilled','partially_fulfilled','fulfilled','cancelled')` · required · default `unfulfilled`
- `subtotal` · `decimal(15,2)` · required · default `0.00`
- `discount_amount` · `decimal(15,2)` · required · default `0.00`
- `tax_amount` · `decimal(15,2)` · required · default `0.00`
- `shipping_amount` · `decimal(15,2)` · required · default `0.00`
- `total_amount` · `decimal(15,2)` · required · default `0.00`
- `notes` · `text` · nullable · default `NULL or unspecified`
- `created_by` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `invoice_number` · `varchar(50)` · nullable · default `NULL or unspecified`
- `discount_percentage_mode` · `tinyint(1)` · required · default `0`
- `discount_percentage` · `decimal(5,2)` · required · default `0.00`
- `normal_delivery_amount` · `decimal(15,2)` · nullable · default `NULL or unspecified`
- `additional_shipping_amount` · `decimal(15,2)` · nullable · default `NULL or unspecified`

Indexes · `created_by(created_by)` · `invoice_number(invoice_number)` unique · `order_number(order_number)` unique · `orders_customer_id(customer_id)` · `orders_order_date(order_date)` · `orders_payment_status(payment_status)` · `orders_status(status)` · `PRIMARY(id)` unique

Foreign keys · `created_by → users.id` · `customer_id → customers.id`

### `payments`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `payment_reference` · `varchar(100)` · required · default `NULL or unspecified`
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `payment_method` · `enum('cash','card','bank_transfer','online','wallet','cheque','other','koko','mintpay')` · required · default `NULL or unspecified`
- `payment_status` · `enum('pending','authorized','paid','failed','cancelled','refunded','partially_refunded','unpaid','partially_paid')` · required · default `unpaid`
- `amount` · `decimal(15,2)` · required · default `NULL or unspecified`
- `transaction_reference` · `varchar(150)` · nullable · default `NULL or unspecified`
- `payment_date` · `datetime` · nullable · default `NULL or unspecified`
- `notes` · `text` · nullable · default `NULL or unspecified`
- `processed_by` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED
- `updated_at` · `datetime` · required · default `CURRENT_TIMESTAMP` · DEFAULT_GENERATED on update CURRENT_TIMESTAMP
- `payment_number` · `varchar(50)` · nullable · default `NULL or unspecified`

Indexes · `payment_number(payment_number)` unique · `payment_reference(payment_reference)` unique · `payments_order_id(order_id)` · `payments_payment_date(payment_date)` · `payments_payment_status(payment_status)` · `PRIMARY(id)` unique · `processed_by(processed_by)`

Foreign keys · `order_id → orders.id` · `processed_by → users.id`

### `review_email_opt_outs`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `email_hash` · `char(64)` · required · default `NULL or unspecified`
- `opted_out_at` · `datetime` · required · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `NULL or unspecified`
- `updated_at` · `datetime` · required · default `NULL or unspecified`

Indexes · `email_hash(email_hash)` unique · `PRIMARY(id)` unique

Foreign keys · none recorded

### `review_invitations`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `status` · `enum('pending','processing','reminder_pending','completed','skipped','failed')` · required · default `pending`
- `scheduled_at` · `datetime` · required · default `NULL or unspecified`
- `sent_at` · `datetime` · nullable · default `NULL or unspecified`
- `reminder_at` · `datetime` · nullable · default `NULL or unspecified`
- `reminder_sent_at` · `datetime` · nullable · default `NULL or unspecified`
- `next_attempt_at` · `datetime` · nullable · default `NULL or unspecified`
- `processing_started_at` · `datetime` · nullable · default `NULL or unspecified`
- `processing_token` · `varchar(64)` · nullable · default `NULL or unspecified`
- `opted_out_at` · `datetime` · nullable · default `NULL or unspecified`
- `attempt_count` · `int unsigned` · required · default `0`
- `last_error` · `text` · nullable · default `NULL or unspecified`
- `created_at` · `datetime` · required · default `NULL or unspecified`
- `updated_at` · `datetime` · required · default `NULL or unspecified`

Indexes · `order_id(order_id)` unique · `PRIMARY(id)` unique · `review_invitation_reminder_idx(status,reminder_at)` · `review_invitation_retry_idx(status,next_attempt_at)` · `review_invitation_schedule_idx(status,scheduled_at)`

Foreign keys · `order_id → orders.id`

### `warranty_claims`

Column type, nullability and default

- `id` · `bigint unsigned` · required · default `NULL or unspecified` · auto_increment
- `created_at` · `datetime` · required · default `NULL or unspecified`
- `reference` · `varchar(40)` · required · default `NULL or unspecified`
- `submission_key` · `varchar(36)` · required · default `NULL or unspecified`
- `customer_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `order_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `invoice_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `order_item_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `product_id` · `bigint unsigned` · required · default `NULL or unspecified`
- `order_number` · `varchar(50)` · required · default `NULL or unspecified`
- `invoice_number` · `varchar(100)` · nullable · default `NULL or unspecified`
- `customer_name` · `varchar(255)` · required · default `NULL or unspecified`
- `product` · `varchar(255)` · required · default `NULL or unspecified`
- `phone` · `varchar(30)` · required · default `NULL or unspecified`
- `eligibility` · `varchar(255)` · required · default `NULL or unspecified`
- `reason` · `text` · required · default `NULL or unspecified`
- `status` · `enum('Submitted','Under Review','More Evidence Required','Evidence Submitted','Approved','Rejected','Processing','Resolved','Closed')` · required · default `NULL or unspecified`
- `assigned_staff_id` · `bigint unsigned` · nullable · default `NULL or unspecified`
- `evidence_count` · `int unsigned` · required · default `NULL or unspecified`
- `evidence_bytes` · `int unsigned` · required · default `NULL or unspecified`
- `updated_at` · `datetime` · required · default `NULL or unspecified`
- `resolved_at` · `datetime` · nullable · default `NULL or unspecified`

Indexes · `assigned_staff_id(assigned_staff_id)` · `invoice_id(invoice_id)` · `order_id(order_id)` · `PRIMARY(id)` unique · `product_id(product_id)` · `reference(reference)` unique · `warranty_claims_idx_0(customer_id,submission_key)` unique · `warranty_claims_idx_1(status,created_at)` · `warranty_claims_idx_2(order_item_id,status)`

Foreign keys · `assigned_staff_id → users.id` · `customer_id → customers.id` · `invoice_id → invoices.id` · `order_id → orders.id` · `order_item_id → order_items.id` · `product_id → items.id`

## 46. Final executive assessment

1. **What works locally.** Local card availability was independently verified, earlier real local quotes worked for both customer and guest, and the requester reported hosted redirection. This does not establish actual approval, evidence receipt or settlement.
2. **What approval does.** A correctly routed signed callback can be verified and recorded. With the inspected local settlement flag off, even an accepted success does not pay the order, payment or invoice, confirm the attempt, or deduct stock. With the gate authorized and all checks passing, one transaction updates those records and consumes stock correctly; operational approval remains separate. This behaviour is verified from source and historical disposable tests, not a new approval run.
3. **What failure does.** Decline/cancel/abandonment and connectivity loss do not independently prove finality. Uncertain attempts can strand reservations. Guest recovery is status-scoped. Registered My Orders can open payment status, but no general Continue Checkout for an initiated terminal order or safe multiple-attempt workflow exists.
4. **Financial safeguards and gaps.** Receipt, settlement and fulfilment are distinct. Server controls block unresolved fulfilment; scoped sales exclude unpaid card. Locks, evidence identity and transaction checks protect the existing single-success workflow. A general one-invoice constraint and exactly-once external delivery are not established. Provisional emails/admin notices can mislead, while the paid-card outbox has no registered delivery worker. Hosted data/privacy, refund authority, observability and historical reconciliation remain open.
5. **What to build.** First verify provider/isolated infrastructure and end-to-end successful settlement, including coherent Admin and reporting. Second improve uncertain-state operations and independently verified release. Only then build the hybrid retry lineage. UI wording, scoped projections, operator diagnostics and notification policy can improve independently; terminal release, automated expiry, retries and verified refunds depend on authenticated provider semantics. Preserve COD quoting, stock, operational approval, delivery collection, communications and reporting.
6. **Deployment.** Local and staging can share code with isolated profiles. A mismatched frontend/backend, missing migrations or wrong callback can break staging. Never commit secrets, temporary tunnel URLs, local configuration, private data or unrelated working files. Verify staged SHA, migration schema, privacy, backups, callback and notification suppression before a reviewed deployment. Production requires separate activation approval and all financial, security, provider and acceptance gates.

| Readiness area | Assessment | Why |
|---|---|---|
| Local hosted initiation | Conditionally ready | Backend readiness was verified and requester observed hosted redirection. Current approved tunnel/callback topology was not independently validated. |
| Local successful settlement | Not ready | Sandbox settlement was disabled in the inspected profile; no genuine approved end-to-end settlement run is independently verified. |
| Local complete lifecycle | Not ready | Terminal finality, stock release coverage, sequential retry and post-settlement communications remain incomplete. |
| Staging deployment | Conditionally ready | Only once the release diff, deployed schema, environment/identity, privacy, compatible assets, backup and rollback are verified and approved. |
| Staging sandbox acceptance | Not ready | Hosted callback, effective flags, protected synthetic test plan and actual provider success are unverified. |
| Production card activation | Not ready | Live not approved; provider semantics, recovery, notification, security/reporting and independent acceptance remain required. |

**Final read-only compliance.** The audit used source/Git inspection, aggregate read-only local SQL and a local availability GET. It did not execute payment, notification or acceptance tests, change configurations, start jobs, mutate data, alter application code, contact hosted deployments or commit/push. Only the audit deliverable was created across the installments. The interim audit filename was moved to the requested final filename so there is one repository audit document.

## 47. Completion, evidence coverage and read-only compliance

### 47.1–47.2 Investigation completion and coverage

The audit addresses South West's online ecommerce paths. Each row points to the detailed findings in its numbered section. Files below are anchors and the full source/test inventories are in §§36 and 45. Database references are schema metadata or aggregate inspection from Appendix B, never customer records. “Partially completed” means the source review is documented but a material runtime, provider or hosting conclusion remains unverified. No section was wholly blocked or silently omitted.

| Section | Scope and source anchors | Tables or evidence inspected | Finding or remaining uncertainty | Status |
|---|---|---|---|---|
| 1 | Objective and evidence | Checkout.vue, gatewayApplicationService.js | Source and local runtime | Scope and evidence distinctions established | Completed |
| 2 | Restrictions | Read-only execution history | Repository and SQL history | Audit deliverable was the only repository output | Completed |
| 3 | Project context | app.js, Order.js | orders, payments | Online sales scoped | Completed |
| 4 | Baseline | Git inspection, Appendix A | Branch, HEAD and path inventory | No historical hash of every prior file | Completed |
| 5 | Architecture | gatewayRouterFactory.js, gatewaySettlementService.js | Orders, attempts, stock and invoice schema | Current and proposed flows separated | Completed |
| 6 | Availability | paymentAvailability.js, payableSandboxGate.js | Local availability and config | Hosted profiles and historic mismatch cause unverified | Partially completed |
| 7 | Pricing | customerPricingService.js, checkoutQuotation.js | Order/item/price and stock relationships | Server quote and revalidation traced | Completed |
| 8 | Registered checkout | customerCheckoutController.js | orders, cart, payments, reservations | Ownership, provisional commit and handoff traced | Completed |
| 9 | Guest checkout | guestCheckoutController.js, gatewayRecoveryService.js | guest sessions, idempotency, recovery | Scoped ownership with browser-context limits | Completed |
| 10 | SDK session | gatewayOrchestrationService.js, payableSdkService.js | attempts and provider evidence | Provider dispatch idempotency and genuine flow not verified in audit | Partially completed |
| 11 | Success | gatewaySettlementService.js, gatewayInvoiceSettlement.js | attempts, evidence, payments, invoice, inventory | Atomic source path; genuine settlement not verified | Partially completed |
| 12 | Failure | payableWebhookParser.js, gatewaySettlementService.js | evidence, attempt, payment, holds | Browser/transport and signed failures separated; external semantics in §40 | Completed |
| 13 | Cancel/abandon | orderStatusController.js, PaymentResult.vue | order, attempt, reservations | No browser-driven terminal transition | Completed |
| 14 | Continue Checkout | gatewayPaymentFlow.js, gatewayApplicationService.js | attempt, order, recovery tokens | Initiated retry absent; design proposed | Completed |
| 15 | States | Order.js, Payment.js, GatewayPaymentAttempt.js | Actual enums in Appendix B | Operational and financial axes distinguished | Completed |
| 16 | Inventory | gatewayStockReservationService.js, inventoryStockController.js | stock, reservations, stock movements | Creation, release and consume guards traced | Completed |
| 17 | Cart | registered/guest checkout controllers, Checkout.vue | cart and guest sessions | Consumed before settlement; no safe automatic restoration | Completed |
| 18 | Email | emailService.js, gatewayPaymentOutbox.js | invoice, notification and outbox states | Pre-payment mail and unwired paid worker | Completed |
| 19 | Admin notices | adminNotificationController.js, checkout controllers | admin notifications, audit | New-order write precedes settlement | Completed |
| 20 | Invoice | gatewayInvoiceSettlement.js, orderDocumentController.js | invoices, adjustments, outbox | Draft before payment, paid after settlement | Completed |
| 21 | Admin views | Orders.vue, OrderDetails.vue, gatewayAdminRoutes.js | orders, payments, reconciliation | Source reviewed; hosted permission/exposure not verified | Partially completed |
| 22 | Reporting | reportService.js, salesOrderScope.js | orders, payments, sale movements | Operational counts differ from recognized sales | Completed |
| 23 | Delivery | deliveryController.js, gatewayFinancialGuard.js | deliveries and financial links | Server guard traced; hosted concurrent workflow unverified | Partially completed |
| 24 | Database | Appendix B, migration 164 | 35 table schemas and aggregate rows | Local verified; hosted database excluded | Completed |
| 25 | Webhook | gatewayApplicationRoutes.js, payable-sandbox-webhook.cjs | evidence and reconciliation | ACK boundary traced; hosted delivery/retry not verified | Partially completed |
| 26 | Result page | PaymentResult.vue, gatewayPaymentFlow.js | Status and recovery associations | Authorized status and message mappings reviewed | Completed |
| 27 | My Orders | customerOrderController.js, MyOrders.vue | order/payment/address/delivery | History persists, initiated retry absent | Completed |
| 28 | Reconciliation | gatewayAdminService.js, gatewayReconciliationService.js | evidence, attempts, recovery audit | Trusted adapter/provider inquiry unavailable | Partially completed |
| 29 | Refund | gatewayRefundService.js, gatewayRefundSettlementService.js | refunds, adjustments, invoices | Legacy source reviewed; provider dispatch and finality unverified | Partially completed |
| 30 | Concurrency | gatewayOrchestrationService.js, gatewaySettlementService.js | unique keys and locks in Appendix B | Current controls and 17 scenarios reviewed; new tests not authorized | Completed |
| 31 | Security | customerAuthMiddleware.js, gateway routes and config | scoped tokens and evidence | Source controls reviewed; no hosted or penetration verification | Partially completed |
| 32 | Logging | app.js, webhook forwarder, outbox | evidence, reconciliation, outbox | Source coverage; hosted and tunnel logs unavailable | Partially completed |
| 33 | Workers | review-email.js, warranty-mail.js, gatewayPaymentOutbox.js | queue and expiry-related schema | Repository reviewed; hosted cron unknown | Partially completed |
| 34 | Environments | stagingBuild.mjs, stagingRuntime configuration | local identity, hosting source | Deployed staging and production unverified | Partially completed |
| 35 | Release | .cpanel.yml, staging-migrate.js | local ledger, Git refs | External automation and target schema unverified | Partially completed |
| 36 | Existing tests | Per-file test source inventory | historical and disposable test design | No test executed during audit | Completed |
| 37 | Acceptance | 217 planned cases and case profiles | expected test fixtures only | Plan documented and unexecuted | Completed |
| 38 | Cross-module | customerController.js, reviewInvitationService.js and source index | orders, invoice, delivery and report projections | Consumer risks and conditional evidence recorded | Completed |
| 39 | Assumptions | checkout, financial guard and reports | order/attempt/invoice/stock relations | Existing and hypothetical rules distinguished | Completed |
| 40 | Provider | public PAYable SDK docs, payableSdkService.js | No provider operations | Finality, retry, refund and routing dependencies unresolved | Partially completed |
| 41 | Current vs desired | §41 matrix and §37 test cases | finance and stock transitions | Gaps distinguished from requirements | Completed |
| 42 | Architecture | §42 alternatives and diagrams | proposed transaction and schema rules | Recommendation only | Completed |
| 43 | Roadmap | P0-01 through P7-01 | proposed migration and rollback scope | Eight tasks identified | Completed |
| 44 | Risks | R01–R10 register | Local evidence plus source | Conditional critical scenario identified separately | Completed |
| 45 | Deliverable | Contents, lifecycle matrix, appendices and index | Evidence classes and data limits | Consolidated report reviewed | Completed |
| 46 | Assessment | Readiness matrix | Source/aggregate/local runtime evidence | All environments classified | Completed |
| 47 | Final compliance | Branch/HEAD/status, execution history and scan | Read-only SQL and local GET history | Byte-for-byte pre-audit checksum not captured | Completed |

**Coverage totals:** 33 completed, 14 partially completed, 0 blocked as entire sections, 0 not applicable.

### 47.3 Repository integrity and 47.4 operation history

Branch and full HEAD were re-read. Appendix A was compared line-for-line with the final ordered Git status after excluding the audit filename. Tracked modification paths and unrelated untracked paths matched, and the index was empty. The interim audit filename was used in earlier installments and moved to the authorized final path; no second audit file remains. Status comparison establishes unchanged tracked/untracked *membership and status*, not historical byte identity of an already-modified file. A pre-audit byte-level snapshot and environment file checksums were not captured. The audit execution history contains no source, configuration or dependency writes.

The execution record shows read-only Git, file/source inspection, public SDK documentation, a localhost availability GET, and an identity-checked local schema and aggregate SQL inspection under a read-only transaction. It contains no database INSERT, UPDATE or DELETE, DDL, migrations, seeders, inventory or reservation changes, order creation, provider session, settlement, refund, email, SMS, external notification, staging/production change, configuration change, live activation, Git mutation or deployment. This establishes the operations performed by the audit only. It does not establish what pre-existing processes or other operators did outside it. No acceptance tests, workers or recovery actions were run.

### 47.5–47.6 Sensitive information and quality

Reviewed the consolidated document for credentials, private configuration, session/recovery secrets, customer contact and address fields, card authentication material and raw signed payloads. The schema appendix lists field names and defaults, not row contents. Runtime evidence is aggregate/sanitized. Gitleaks reported no findings; automated detection is a check, not a guarantee about uninspected external material.

The document separates provider approval, evidence acceptance and paid settlement; uncertain outcome, browser cancellation and verified finality; reservation and physical deduction; operational count and recognized sales; attempt and confirmed order; registered and guest flows; historical tests and actual audit runtime. §37 contains planned rather than executed cases. §41–46 distinguish proposals and release readiness by environment. Existing COD rules remain the comparison baseline; no readiness percentage is assigned. Runtime scope is the local readiness endpoint and aggregate/schema read, with the customer frontend unavailable during the observed snapshot. Provider approval, hosted DB/cron, callback exposure, and staging/production acceptance were not independently verified.

### 47.7 Development priority summary

| Audit consequence | Next work and task ID |
|---|---|
| Accepted evidence can leave an order unpaid; successful settlement and receipt delivery need coordinated validation (§§11, 25, R01/R05). | P1-01 after P0-01 verifies isolated prerequisites. Then P5-01 connects authorized once-only communication. |
| Failure, cancellation and abandonment leave uncertain payment and may pin stock (§§12–16, 28, R02/R03). | P0-01 obtains provider finality rules; P2-01 adds approved terminal handling with late-success protection. |
| Continue Checkout and multi-attempt history are missing (§§14, 41.6, 42). | P3-01 requires P1-01 and P2-01. Protect winner uniqueness, immutable quote lineage and reserve recreation. |
| Admin provisional visibility, paid order messages and refunds require clear state and permission boundaries (§§18–21, 28–29, R04/R08/R09). | P4-01 implements audited operator workflow; P5-01 distinguishes provisional and paid notifications. Refund stays gated pending provider contract. |
| Operational counts and recognized sales differ, and exports must agree (§§22, 38, R10). | P5-01 aligns classifications and tests COD, invoices, reports and exports. |
| Staging privacy, callback and schema remain unverified (§§31, 34–35, R06/R07). | P0-01 validates isolation and obligations. P6-01 exercises regression and acceptance. P7-01 coordinates deploy/rollback after approval, with separate production release authorization. |

**Recommended first task for approval: P0-01, confirm the provider and isolated-environment contract.** The unresolved external questions are counted as seven capability groups in §40: terminal/late/expiry semantics; authenticated inquiry/resume/cancel; reference reuse/idempotency; transaction-reference uniqueness scope; callback events/ack/retries; delayed and replay behaviour; and provider rollout prerequisites, which include refunds and sandbox merchant/domain approval. Before staging deployment confirm migration/schema, environment and artifact compatibility, protected data, callback and notification suppression, verified backups and rollback. Before production activation also require genuine sandbox financial acceptance, authorized operational/recovery/refund rules, secure communications, reporting and independent release approval. No implementation begins from this audit.

### 47.8–47.9 Final counts and stopping condition

The risk register has 10 unique entries: 1 conditional critical risk if retry safeguards are bypassed, 6 High, 3 Medium and 0 separately registered Low risks. The current one-attempt guard prevents the critical scenario in inspected source. 8 proposed development tasks, 217 planned acceptance cases and 35 inspected table schemas are recorded. The file count is a reproducible minimum of distinct existing repository paths explicitly referenced and read during the final review, not a claim to count every exploratory read across installments. See final inventory count below. The final response closes the audit; stop before development, commit, push or deployment.

Final referenced-file inventory: **152 repository files**. Full audited and rechecked HEAD: `e72047d94bcbaf27fa8cf5f8869d7481a184c149`.
