# Combo Offers Phase 4 — Inventory consumer integration

The Phase 3 schema, service gate, and SQL triggers still restrict positive allocations to disposable socket-only MySQL. No combo cart line, checkout entry, public route, admin combo interface, or new payment flow is enabled. The Phase 3 migration has not been applied to the development database. Ordinary reads fall back to zero allocations when MySQL specifically reports that the allocation table is absent. Other database errors propagate.

## Before and after coverage

| Consumer | Classification | Before Phase 4 | After Phase 4 |
| --- | --- | --- | --- |
| Store product listings, homepage collections, search, product detail and variant offers | Availability read | JavaScript response totals and SQL in-stock filter used physical less reserved stock | `storeProductController` batches allocation reads with current variant/location eligibility. `storeProductListingQuery` uses the shared SQL balance before pagination. Pricing and promotion eligibility are retained. |
| Merchant feed and review catalogue | Availability read | Raw SQL grouped physical less reserved by item and variant | Same feed fields, active online locations, and per-variant grouping. Available quantity now subtracts allocations. |
| Registered cart, add and quantity update | Availability read | Online stock checks used physical less reserved | Reads shared online availability. Existing cart restoration remains display-only and final quote or quantity writes revalidate. No server-side guest-to-registered merge writer was found. |
| Guest session creation, cart add, cart update, and restore | Availability read | Per-variant stock reads during validation | Resolves eligible variants, batches allocation-aware stock reads, and checks combined demand. Restoring an existing session can display an oversize line so it can be corrected. No persistent cart reservations. |
| Registered direct session and ordinary registered/guest quotes | Availability read | Physical less reserved stock | Shared availability, with existing quote fingerprint, shipping, price, and API contracts. The direct session is payment-agnostic. Card quote calculation branches retain the legacy payment-method-specific stock calculation. |
| Ordinary guest and registered order submission | Physical stock writer | Locked stock rows and deducted physical less reserved | Current allocation read after stock locks. Final validation and deduction use the same allocation-aware balances, with exact thousandths for deduction and existing sale movements. Existing order idempotency is preserved. |
| Initial card checkout and reservation creation | Reservation writer, protected | Checks and reserves physical less reserved units | Card stock guards and reservation writes are unchanged. Positive allocations remain gated because this branch has not been made allocation-aware. |
| PAYable continuation, settlement and refund-related processing | Protected | Existing reservation lifecycle and payment safeguards | Unchanged. No shared allocation call was inserted into these paths. See the blocker below. |
| Inventory stock list, status edits, reserved-balance edits, and absolute online counts | Availability read and physical/reserved writer | List tiers used physical less reserved. Absolute counts and edits compared against reserved stock | SQL list tiers subtract allocation. Counts below reserved plus allocated are rejected under the stock lock. Reserved changes and deactivation are checked against allocations as well as the existing reservation safeguards. Empty stock deletion still uses the physical/reserved zero check and existing FK protection. |
| Inventory location deactivate or change type | Stock eligibility writer | Checked current reservations | Locks relevant stock rows and also checks dedicated allocations. |
| Ordinary movements and transfers | Physical stock writer | One movement affected one location. Outbound moves protected reserved stock | Outbound moves protect reserved plus allocated stock. The admin transfer form submits a destination; the same movement endpoint posts both linked legs atomically in stable location order. Existing single-leg movement clients retain their semantics and the outbound guard. Use a paired request for transfers that require atomic posting. |
| Goods receipts and bulk product import | Physical stock writer | Inbound-only stock additions under existing row locks | Unchanged. Positive additions leave reserved and allocated balances intact. Inbound movement handling was tested with positive allocations; the purchase-order receipt and import controllers were audited separately. |
| Physical customer returns, cancellation and return status | Physical stock writer and unrelated status workflow | Manual customer-return movements restock. COD order status changes do not automatically restore physical stock. Payment reservation release is a separate workflow. | Return movements add general stock. COD status changes still leave both physical and allocation balances intact. Existing protected reservation release runs in the payment regression suite. No component returns or automatic restocking were introduced. |
| Inventory totals, availability and low/out-of-stock reports | Availability read | Available was physical less reserved; physical reorder metrics and history use on-hand | Sellable stock and out-of-stock filtering subtract allocations. The JSON reports retain existing fields and add `quantityAllocated`. Physical reorder metrics, dashboard counts and movement history are unchanged. Existing spreadsheet layouts remain compatible. |
| Product stock history and gateway operational reports | Physical/history read, unrelated to sellable stock | Tracks physical receipts/existence or payment reservation state | Unchanged. Allocations should not be presented as sales, receipts or payment reservations. |

## Locking and reconciliation

Ordinary checkout locks eligible online locations for reading, then locks physical stock by variant, location and stock ID. Transfers lock both locations in location-ID order, then the variant and physical stock rows in location order. The allocation test service takes shared location and variant locks before the physical stock lock. Absolute counts already lock the online location and variant before the physical row. Once the physical row is locked, a current allocation read bypasses any earlier repeatable-read snapshot. Read-only batched stock queries use grouped allocation reads and do not lock stock.

For a proposed balance the required condition is `0 <= reserved + allocated <= quantity_on_hand`. An ordinary stock writer rejects a negative adjustment or outbound transfer that would consume any encumbered units. Positive receipts and returns do not allocate inventory. A paired transfer writes the source deduction, destination increase, both movement records, and audit entry in one transaction. Failure writing the destination rolls the whole transfer back.

When counted inventory reflects loss, damage, or a recording error below the protected quantity, record the discrepancy outside the ordinary adjustment. A future authorized reconciliation workflow must lock the affected inventory, identify affected order reservations and combo allocation owners, record and approve the disposition, make any explicit reallocation or release with an audit trail, then post the physical adjustment. It should never silently release allocations to fit the count.

## PAYable release and reacquisition blocker

`gatewayContinuation.evaluateContinuation` invokes `gatewayStockReservationService.prepareReservations` and `reacquireReservations` for eligible released reservations. In preparation, the released-row balance test is `onHand - reserved >= reservation quantity`. Reacquisition increments `quantity_reserved` and marks the prior reservation reserved again. Neither function calls the shared allocation reader, so a released reservation can appear fundable even when some of those units are dedicated to a combo. Shared ordinary consumer integration does not alter that decision. Payment, webhook, settlement, refund and reservation reacquisition code was left untouched.

Before considering an enablement change, separately approve an allocation-aware capacity check under the existing physical stock locks for initial card reservation and reacquisition. Verify replacement and same-session resume, stale or conflicting reservations, mixed stock and allocations, lock order, idempotent callback and settlement, failure/release, and concurrent ordinary checkout/adjustment. The existing live payment protections and financial evidence checks must remain authoritative.

## Remaining work

- Keep the service and SQL allocation gates in place pending the protected reservation decision. Advance combo administration or offer composition only while checkout remains disabled.
- Use allocation-aware available quantities for any future admin availability badges. Show physical, reserved, allocated and sellable values separately. The existing physical count and historical movement views should retain their meanings.
- Ordinary paired transfers are available in the admin form. Any external integration still posting two independent legs should migrate to the paired operation before relying on atomic cross-location balance changes.

## Owner-approved rules for checkout, fulfilment and returns

These requirements guide Phases 9B, 9C and 10. Phase 9A remains limited to the shopping cart. Checkout order creation, cancellation and refund processing belong to the later phases. The existing publication, public activation and normal-application allocation restrictions continue to apply.

### Fulfilment and payment compatibility

- Fulfil all combo units in an order from the same eligible inventory location. Validate aggregate dedicated demand across every combo configuration and quantity, including shared component allocations. Reject checkout if no single location can cover the demand, even when each configuration could be fulfilled separately. Revalidate the sourcing decision under inventory and allocation locks during order creation.
- Eventually support all enabled South West payment methods once compatibility with checkout, stock, reservations and settlement is verified. Disabled methods stay disabled and public Combo Offers activation stays blocked until payment compatibility is proven. PAYable changes require separate approval.

### Cancellation and inactive offers

- Verify stock eligibility before restoring a cancelled combo. Restore eligible stock to its original combo allocation when the offer is still active and eligible. Record the physical inventory movement and make restoration transactional and idempotent so a retry cannot restore stock twice.
- When the original allocation cannot accept restoration, preserve stock accountability and prevent duplication. The cancellation integration must document and implement the fallback disposition once approved.
- Deactivation retains dedicated stock. Authorized administrators can release unused stock through the existing allocation service. In-flight orders remain independent of the current offer status.

### Individual component returns

- Support returns of individual components. Inspect each component before making a stock disposition. Restore resellable components to their original combo allocation when eligible. Defective or damaged components are ineligible for sellable combo stock.
- Record both the physical inventory movement and the allocation movement. The allocation entry tracks dedication of the same units, so the two records must never double-count physical stock. Prevent duplicate return processing.

### Additional packaging weight

- Provide a validated admin field during checkout integration. Default additional packaging weight to zero, use existing shipping weight units, and reject negative or invalid values.
- Use precise weight arithmetic. Calculate the shipment weight of one combo as the sum of the selected component weights plus the additional packaging weight. Add the packaging weight once per combo unit, then multiply the unit shipment weight by the purchased combo quantity.
- Include the calculated weight in the checkout quotation and freeze it in the historical order snapshot.

### Manual component refunds

- Preserve the original component purchase values and the original order and pricing snapshots. An authorized administrator may propose a manually calculated refund. An authorized administrator must approve it.
- Validate the maximum eligible amount after accounting for completed and pending refunds. Prevent excessive or duplicate refunds, require a reason, retain an audit trail, and record approval and completion separately.
- Automatic external refunds are outside this workflow. Existing PAYable refund functionality is outside the scope of the integration.

### Decisions awaiting owner confirmation

Confirm all four policies before implementing component refunds. The fallback stock destination also requires approval before implementing cancellation or return handling that depends on it.

- Tax refund treatment.
- Delivery charge refund treatment.
- Fallback stock destination when the original combo allocation is no longer eligible.
- Roles authorized to approve refunds.

## Phase 4 file inventory

- Catalogue and cart paths use `storeProductController.js`, `storeProductListingQuery.js`, `merchantCatalog.js`, `customerCartController.js`, `guestCheckoutController.js` and `customerCheckoutController.js`.
- Inventory operations use `inventoryStockController.js`, `inventoryStockMovementController.js`, `inventoryLocationController.js` and `inventoryReportService.js`. The paired transfer input is in `Frontend/Admin/src/pages/inventory/CreateInventoryStockMovement.vue`.
- Shared logic is in `stockAvailability.js` and `comboStockAllocation.js`. The allocation service still has the Phase 3 test-only check and uses a shared lock order with inventory writers.
- Verification adds `comboInventoryConsumers.mysql.test.js` and updates the disposable runner, the Phase 3 MySQL fixture and the existing customer media test fixture. The media fixture now supplies stock row and variant IDs for batched availability reads.

## Phase 9C order presentation and dispatch

The project owner approved the order-wide single-location policy already enforced by the Phase 9B COD path. The immutable component records preserve the assigned location ID and the location name captured at purchase. Packing and dispatch use that assignment and the underlying order-item IDs, SKUs and quantities. Phase 9C keeps split fulfilment and automatic transfers outside this workflow. Ordinary product lines retain their existing online stock sourcing rules, so ordinary picks in a mixed order can come from other locations. Dispatch and status updates use the existing delivery workflow without another stock deduction. Combo cancellation, return and partial-shipment operations remain blocked.

The order record contains immutable combo prices, selections, shipping weights, warranty information and a small WebP cover captured at purchase for new orders. The authorized order projection can show that image after the offer is archived or its media is replaced. Older snapshots and unavailable images use the storefront fallback. The order pages and invoices expose the parent amount with descriptive component rows. Accounting and inventory continue to use the underlying component order items. Only the admin order projection exposes frozen sourcing details and component purchase values.
