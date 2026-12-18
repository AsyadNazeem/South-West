# Combo Offers Phase 11B compatibility and migration readiness

**Normal activation remains blocked.** COD passed in the controlled Phase 11A harness. The ordinary card paths can consume capacity already dedicated to combos, the card lifecycle cannot yet account for converted allocations, and the protected migration runner has no approved Combo Offers release path. A fresh historical replay passed with the existing initial role seeder at the bootstrap point. The replay establishes local MySQL compatibility for that sequence.

## Phase 11A failures

| Failure | Classification | Evidence |
| --- | --- | --- |
| Colombo date-window assertion | Pre-existing | Reproduced against clean Git HEAD. |
| Gateway orchestration on disposable MySQL | Environment of the full backend command | Dedicated socket harness passed. |
| Gateway evidence on disposable MySQL | Environment of the full backend command | Dedicated socket harness passed. |
| Isolated MySQL notification lifecycle | Environment of the full backend command | Dedicated socket harness passed. |
| Staging migration runner integrity | New migration-manifest incompatibility | Clean HEAD passes. The working tree adds eight files outside the pinned digest and authorization list. |

The Phase 11A full run reported 1,667 passed, 5 failed and 26 skipped. The separate gateway harness passed 200 checks. These are existing results. Phase 11B changed no application code.

## Payment methods

The server-side registry contains four methods. Evaluating the checkout and quote gates against the local backend dotenv configuration returned enabled only for Cash on Delivery. Deployment configuration was outside this review.

| Method | Local status and combo pricing | Stock and settlement | Recovery and changes required | Safe for combos |
| --- | --- | --- | --- | --- |
| Cash on Delivery | Enabled. The server prices eligible selections, excludes combo value from ordinary promotions, adds packaging weight and freezes the quote inputs and order terms. | No gateway reservation. Locked sourcing uses one eligible location across all combo units. Order creation reduces physical stock and the dedicated balance, and writes movement records. Payment remains pending collection. | Creation is atomic and idempotent. Post-order cancellation requiring restoration, returns and component refunds remain blocked. | Yes in the controlled harness, subject to activation prerequisites. |
| Card through PAYable | Disabled in this local configuration. Ordinary checkout has conditional sandbox/live gates. Combo checkout rejects card, so configured combo card pricing and frozen settlement terms are unverified. | Ordinary checkout reserves first. Verified protected success consumes stock and marks invoice, attempt, payment and order paid. | Verified terminal recovery can release or allow a guarded replacement in supported modes. Add ordinary allocation-aware capacity, explicit combo conversion and component attribution before accepting combos. | No. |
| Koko | Disabled. Combo pricing unverified. | No enabled reservation, deduction or settlement path to accept here. | Verify provider-specific pricing, authentication, settlement, stock accounting and terminal recovery in a separately approved integration. | No. |
| Mintpay | Disabled. Combo pricing unverified. | No enabled reservation, deduction or settlement path to accept here. | Same independent acceptance requirements as Koko. | No. |

## Protected reservation functions

Paths are relative to `Backend/src`. Amounts below are stock units. Let **P** be physical on-hand, **R** reserved and **D** the sum of unconverted dedicated balances for that stock row.

| Function and path | Current calculation, transaction and locking | Required calculation and ordinary order effect |
| --- | --- | --- |
| `checkoutGuest`, `controllers/guestCheckoutController.js`; `checkout`, `controllers/customerCheckoutController.js` | Initial card capacity is `max(0,P-R)`. The order-creation transaction locks stock rows by variant, location and stock ID, increases R and inserts a reservation keyed by order and stock. Physical stock stays unchanged. | Use `max(0,P-R-D)` for preflight and each write. With D=0, existing ordinary capacity and source selection stay the same. |
| `prepareReservations`, `services/gatewayStockReservationService.js` | Reads reservation rows in stock order. With locking enabled it locks order items, relevant catalogue records where requested, stock rows, reservation rows and reservation aggregates. It checks order-item quantities and absence of prior sales. For released rows it requires `P-R >= q`; for held rows it checks R and the reservation aggregate. | Released ordinary rows require `P-R-D >= q`. Held ordinary rows already occupy R. Check consistency and preserve their existing entitlement. A future combo reacquisition must validate original dedicated capacity and source mapping. |
| `reacquireReservations`, same service, via `evaluateContinuation` in `services/gatewayContinuation.js` | Uses the prepared set to add q to R and change released rows to reserved. Runs inside the locked replacement transaction after validated terminal history and frozen checkout terms. | Ordinary arithmetic stays unchanged once the released-row capacity check passes under the same locks. Future combo conversion debits D and credits R atomically. |
| `consumeReservations`, same service | Calls locked preparation inside the settlement transaction. Decreases P and R by q, writes sale movements and transitions rows to consumed. | For held stock, continue subtracting from P and R once. Persist component attribution from reservation links. Unconverted D stays unchanged during consumption. |
| `releaseReservations`, same service | Locks stock and reservation rows in stock order, checks reserved aggregates and optional full order coverage, decreases R and marks released within the caller transaction. P stays unchanged. | Ordinary release remains the same. Combo release needs an approved disposition for the converted units. |
| `settleEvidence` and `recoverTerminalFailure`, `services/gatewaySettlementService.js` | Evidence, attempt, order, payment, invoice and stock checks run through the transactional settlement coordinator. Verified success consumes reservations in protected modes. Authorized terminal recovery checks for conflicting success, releases reserved stock and writes an audit record. Duplicate success and conflicts use existing evidence and reconciliation paths. | Keep evidence and settlement guards. Validate source and component coverage before stock writes. Reconciliation must leave failed stock work atomic and preserve ordinary settlement behavior. |

### Exact proposed source changes for ordinary card protection

1. In both checkout controllers, build `lockedBalances` for card as well as COD via the existing `readStockAvailability(models, stockRows, transaction, { current: true })` after stock locks. Remove the card-only raw subtraction from subtotal stock validation and the per-row reservation loop. Recompute capacity using the current in-transaction stock instance and the captured dedicated quantity after each write. Use existing precise stock-unit conversion for comparison and addition. Preserve order, payment and reservation persistence and existing idempotency behavior.
2. Align the early card availability paths with the same pool. In guest `validateCartItems`, replace the card branch using `getOnlineStock` with the existing batched `readOnlineAvailability` result. In registered `quote`, use `availableByVariant(await readStockAvailability(db, stockRows, transaction))` for card too. Quote reads remain advisory; the locked checkout check decides admission.
3. In `prepareReservations`, evaluate ordinary released rows with `readStockAvailability`. Use `{ current: true }` after each physical stock lock in the locked path and ordinary read semantics for advisory continuation. Load the helper lazily inside the released-row path because `stockAvailability.js` imports the existing stock-unit parser from the reservation service. Keep the current narrowly scoped missing-allocation-table compatibility for pre-migration ordinary deployments. Propagate unrelated database failures. A normal combo-enabled runtime must fail its schema readiness check if allocation tables are absent.
4. Preserve the existing stock lock order `variant_id, location_id, id`. Acquire allocation row locks only after the corresponding physical locks, ordered by `stock_id, id`. Keep order and gateway attempt locks ahead of stock where the verified gateway path already does so. Add concurrency tests across checkout, allocation and settlement before approving the lock graph. Ordinary consume and release require no new allocation writes.

## Proposed combo card lifecycle

Use the existing unique aggregate reservation per order and stock. Add a separate, approved additive schema for immutable source contributions keyed by reservation and order item. Record contributed quantity, source type and, for combo contributions, the original allocation and immutable component references. Enforce matching stock, order, variant and location, with exact totals across mixed ordinary and combo contributions. Keep existing ordinary reservation rows compatible without backfill. Use unique event identities for conversion, release and any authorized reacquisition per attempt, with reservation state as the transaction guard.

| Transition | Required behavior |
| --- | --- |
| Initial reservation | Freeze pricing, component values, weight and chosen sourcing. Lock stock and allocations, recheck aggregate demand and choose one eligible location for all combo units. In the same transaction, credit R and debit the original D by the exact combo quantity. P stays unchanged. Ordinary contributions use general capacity. Write component links and conversion events with the order and existing reservation rows. |
| Verified success | Validate attempt, evidence, invoice, reservation coverage and original links. Consume R and deduct P once, record physical and component attribution, and mark payment and reservation states within the existing settlement transaction. A replay returns the prior outcome. |
| Failure, checkout abandonment or uncertainty | An abandoned browser session, redirect or timer cannot establish terminal failure. Retain the hold while evidence is ambiguous and follow verified payment reconciliation. Late success while a hold remains can consume it once. Success conflicting with an already verified terminal disposition goes to reconciliation with no implicit new stock deduction. |
| Verified terminal release or replacement | Release only when existing verified terminal recovery authorizes it and the approved allocation disposition can be completed transactionally. If the original allocation is still eligible and restoration is authorized, reduce R and restore its D with an idempotent event. A replacement must use verified terminal history, unchanged terms and the original linked source, and reconvert the stock under locks. Insufficient eligible allocation blocks the replacement. |
| Original allocation ineligible | The owner has yet to approve fallback disposition. Route to operational reconciliation, retain the hold safely pending a decision and record the reason. No automatic transfer, general-stock release or refund is authorized. |

A terminal payment failure before fulfilment is distinct from Phase 10 post-order cancellation, component returns and refunds. Both depend on an approved rule for stock that cannot return to its original allocation. The current proposal defines no fallback or external refund behavior. Card enablement requires a complete verified terminal recovery policy.

## Required regression cases

Run these against socket-only disposable gateway and Combo Offers fixtures with synthetic payment evidence, stubbed provider transport and no mail delivery. Exercise guest and registered checkout where applicable. Assert persisted order, reservation, stock, allocation, movement and evidence state after each transition.

| Case | Fixture and expected result |
| --- | --- |
| Ordinary card with dedicated stock | Start with P=10, R=2, D=5. Ordinary demand 4 is rejected. Demand 3 results in P=10, R=5, D=5. |
| Last general unit | Two connections contend for one general unit with other units dedicated. Exactly one reservation commits. A duplicate checkout key returns the same order and leaves one reservation. |
| Combo conversion | With P=10, R=2, D=5 convert two dedicated units. Result is P=10, R=4, D=3, with exact component links and one conversion event per contribution. Repeat with two configurations and aggregate demand. Reject split sourcing even when combined locations have enough stock. |
| Concurrent ordinary and combo checkout | Interleave ordinary checkout and combo conversion with separate transactions, including a mixed order with the same stock row used by both pools. Assert P ≥ R + D and exact contribution sums after each commit. Also contend with an admin allocation mutation. |
| Settlement and duplicate settlement | Consume the two converted units. Result is P=8, R=2, D=3. Repeat success and race two workers; each component is attributed once and physical deduction occurs once. |
| Released ordinary reservation | After release, dedicate the previously free units. A replacement with insufficient general stock fails without touching balances; one with sufficient general capacity reacquires once. |
| Verified terminal failure and combo retry | Verified terminal evidence restores eligible original D once while lowering R. Browser abandonment and unverified provider evidence leave both unchanged. Reacquisition reconverts only sufficient and eligible original D. Ineligible source stays held for reconciliation pending disposition approval. |
| Late success | Success while a valid hold remains consumes it once. Conflicting success following verified release goes to reconciliation without a new deduction. |
| Transaction rollback | Inject failure after writing a reservation, conversion event or sale movement. Assert all linked stock, order and financial changes roll back together. Retry safely. |
| Compatibility | With zero dedicated stock, preserve ordinary quote, reserve, release, replacement and settlement. With the optional allocation tables absent, preserve supported legacy ordinary behavior. Re-run the existing gateway, inventory, quote and checkout suites. |

## Proposed protected migration manifest

The current runner pins **169** names and file contents, comprising **155** legacy migrations and **14** explicitly authorized gateway migrations. The exact approved gateway inventory comes from `EXPECTED` and the six later constants in `Backend/scripts/staging-migrate.js`.

| Existing authorized sequence |
| --- |
| `20261210180000-create-gateway-lifecycle.js` |
| `20261210190000-create-gateway-payment-evidence.js` |
| `20261210200000-create-gateway-refund-evidence.js` |
| `20261210210000-create-gateway-recovery-tokens.js` |
| `20261210220000-create-gateway-reconciliation.js` |
| `20261211010000-create-gateway-invoice-records.js` |
| `20261211120000-add-gateway-attempt-provenance.js` |
| `20261211130000-create-gateway-recovery-audit.js` |
| `20261212143000-create-order-stock-reservations.js` |
| `20261215100000-add-gateway-outbox-delivery-metadata.js` |
| `20261215110000-create-gateway-refund-requests.js` |
| `20261215120000-add-gateway-notification-manual-retry.js` |
| `20261215130000-add-payable-direct-attempt-provenance.js` |
| `20261216190000-add-payable-session-persistence.js` |

The existing digest is `9d2aa7a4b379f29746fa96274a35377d352f28df855ac82be97c9d5ac3fa553d`. Recomputing the digest for the 169 local historical files produced that value. The runner requires regular files at their resolved paths and hashes each sorted filename, NUL byte, file bytes and NUL byte using SHA-256. For the current **177** files the exact proposed digest is `a85ad5bc5be7f0d1863e95e957f8515a2acf7de277550a1a0e0faffceb417248`.

Append this explicit release suffix to the authorized sequence after the session migration. Retain the 155-file legacy count and all existing integrity, unknown-ledger, duplicate and release-order checks.

```js
const COMBO_MIGRATIONS = Object.freeze([
    '20261217150000-create-combo-offers.js',
    '20261217160000-add-combo-authoring-permissions.js',
    '20261217161000-allow-atomic-combo-component-reordering.js',
    '20261217162000-add-combo-homepage-placement.js',
    '20261217163000-add-combo-variant-image.js',
    '20261217164000-create-combo-cart-lines.js',
    '20261217165000-add-combo-packaging-weight.js',
    '20261217166000-create-combo-order-snapshots.js'
]);
```

A checksum and allowlist update alone cannot authorize the new release. Apply mode currently selects historical gateway release branches and would reject an eight-file Combo Offers suffix. After separate approval, add a dedicated branch accepting only the exact eight-file pending sequence with the complete 169-entry historical ledger. Staging databases behind that baseline require their prior approved runner and release procedure. Keep the current gateway release counts bound to the historical 14-file list. Before executing the Combo Offers branch, validate target identity, historical/session schema, required InnoDB parent keys and absence of partial Combo Offers objects, conflicting columns and a previous release marker. Use the proposed one-use marker `staging_combo_release_started` and the current durable ledger write after each successful migration. On any interruption, retain the marker and require a reviewed recovery. After the sequence, verify all eight ledger entries, required tables, constraints, triggers and permission definitions. Inspect mode should report exact pending files and partial-state errors without writing.

The project owner must separately approve the exact names, digest, runner change and release scope. A future staging release requires verified target identity, MariaDB rehearsal against a disposable restored copy, quiesced writers, a verified restore point, an inspect-only preflight and post-release verification. Local MySQL replay establishes neither hosted engine compatibility nor authorization for deployment. No protected file or historical migration was edited.

## Historical replay and activation prerequisites

The migrations-only replay ran 107 of 177 files and stopped at `20261101130000-add-users-roles-manage-permission.js` with `Admin role not found`. On a second fresh disposable MySQL 9.4.0 schema, the repository’s `20260927175105-initial-roles.js` seeder ran immediately after `20260927171750-create-roles.js`. All **177** migrations then executed in filename order. A separate verification run confirmed ten added combo tables, all pre-combo tables and seeded roles preserved, six permission definitions, 175 foreign keys across the final schema, foreign-key rejection of an orphan combo order line, the nullable ordinary order-item link, and six snapshot and allocation triggers. The replay used a confirmed socket-only database and did not run user or test-user seeders. Phase 11A separately exercised a populated ordinary cart through an additive upgrade and empty combo rollback/reapply. A production-shaped dataset and the hosted MariaDB version remain outside the verified scope.

Phase 11C requires the following approvals and checks before normal local activation.

1. Approve, implement and prove ordinary card protection. Verify compatibility for every payment method that will remain enabled. If card is in scope, approve the reservation conversion design and terminal stock disposition, then pass the disposable regression matrix. Leave disabled methods disabled.
2. Approve the protected manifest and its dedicated runner validation separately. For the target local database, verify identity and the exact historical ledger, rehearse on a disposable restored copy, confirm a restorable backup, and quiesce writers for the reviewed local migration. A fresh local install must include the historical role bootstrap.
3. Assign scoped roles explicitly from `combo_offers.view`, `create`, `update`, `publish`, `archive` and `allocate_stock` under the `combo_offers` namespace. Inventory visibility requires `inventory.view`; allocation operations also require `inventory.update`. Verify denial for unauthorized staff.
4. Obtain separate approval for the server-owned publication, public catalogue and checkout gates, the allocation service guard and the SQL positive-balance restriction. Verify catalogue data, verified shipping weights, payment status and the location policy before flipping any gate. Current gates admit the workflows only in controlled fixtures.
5. Confirm the operational handling of affected combo orders before activation. Post-order restoration, individual returns, component refunds and related restocking remain blocked while Phase 10 is postponed.

## Git diff

Phase 11B added this report only. The replay script and logs are verification artifacts outside the repository. Existing uncommitted work was preserved. No application code, payment flags, protected manifest or historical migration files changed. No public activation, normal allocation, external payment or refund, development database migration or reset, deployment, commit or push occurred. Phase 10 remains postponed.

The tracked working-tree diff remains 58 files, 1,483 insertions and 451 deletions. The 95 untracked files include this report and earlier work. `git diff --check` passed.
