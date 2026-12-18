# Combo Offers Phase 11A acceptance

## Implementation reviewed

| Area | Coverage |
| --- | --- |
| Sri Lankan address validation | Backend postcode and address validation, guest and registered address handling, checkout and postcode frontend regression tests. |
| Schema and inventory | Offer ownership, eligible variants, allocation balance and event history, reservation-aware ordinary availability, stock count and transfer guards, and concurrent stock mutation. |
| Admin | Permission-based navigation and operations, two- and five-product authoring, fixed and configurable variants, restricted variants, pricing and readiness, media and mapping, reordering, duplication, allocation and archive safeguards. |
| Storefront and cart | Homepage placement, catalogue listing and search, bounded sorting and paging, eligible media, wizard progress, fixed selections, server pricing, cart persistence and edits, guest merge and mixed-cart totals. |
| COD checkout | Guest and registered pricing and sourcing, discount exclusion, packaging weight, updated quote handling, locked deduction, multi-configuration aggregate demand, idempotency and immutable order records. |
| Orders and fulfilment | Customer history, details and guest tracking, admin picking and location, invoice PDFs, local email previews and individual component warranty references. Dispatch preserves the original stock movements. |

Two order-presentation regressions were corrected. The controllers again place strict-mode directives before executable declarations. Ordinary tracking and order-email item mappings preserve their prior fields and values, while combo output retains its pricing fields.

## Local migration sequence

After the existing application schema is installed, apply these files in order through an approved local migration procedure.

1. `20261217150000-create-combo-offers.js`
2. `20261217160000-add-combo-authoring-permissions.js`
3. `20261217161000-allow-atomic-combo-component-reordering.js`
4. `20261217162000-add-combo-homepage-placement.js`
5. `20261217163000-add-combo-variant-image.js`
6. `20261217164000-create-combo-cart-lines.js`
7. `20261217165000-add-combo-packaging-weight.js`
8. `20261217166000-create-combo-order-snapshots.js`

The disposable catalogue fixture created the legacy schema, inserted an ordinary active cart, applied all eight migrations, rolled them back in reverse while the combo tables were empty, and reapplied them. The ordinary cart survived and the permission definitions matched the registry. The schema tests exercised foreign key ownership and rollback protection for populated history. Checkout tests exercised immutable order snapshots. The starting schema was generated from legacy models and supporting migrations. A full historical replay and an upgrade of a production-shaped database export remain unverified.

## Payment compatibility and Phase 11B

| Method | Current Phase 11A finding |
| --- | --- |
| Cash on delivery | Compatible in the disposable harness. Quotation and locked creation both enforce aggregate same-location dedicated stock. |
| Card through PAYable | Combo checkout remains blocked. The existing ordinary lifecycle regression suite ran independently. |
| Koko and Mintpay | Disabled by default. Combo compatibility is unverified. |

The existing protected reservation path tracks physical stock rows and quantities. Initial ordinary card reservation and released-reservation reacquisition can compute capacity as on-hand minus reserved, which leaves dedicated units in that capacity. Protected settlement expects reservation quantities to match order-variant demand, consumes physical and reserved balances transactionally, and records movements. Release changes the reserved balance without selling physical stock.

Phase 11B should first prove pool isolation in the protected stock service. Under the existing row locks, initial and reacquired ordinary reservations must subtract dedicated stock. For future combo reservations, carry immutable source and allocation references per component, aggregate demand before choosing one eligible location, and distinguish allocation held for an in-flight payment from inventory available for other combo orders. Define a consistent lock order through reservation, expiry, reacquisition, settlement and release. Before any activation, test simultaneous ordinary purchases, combo allocations and reservation retries, late success, duplicate settlement, insufficient reacquisition and movement reconciliation. Treat payment flags, PAYable integration and webhooks as separate approval scope.

## Security and performance

The disposable suites exercised role and operation permissions, public and positive-allocation gates, private media, cart and order ownership, guest tracking tokens, client pricing tampering, checkout idempotency and competing stock mutations. Storefront catalogue queries batch price and stock reads and offer bounded pages. Cart availability uses a bounded search of up to 50,000 steps. Catalogue sorting can still evaluate a candidate set before pagination. Performance evidence consists of code review and fixture runs. Large-catalogue throughput and checkout load were unmeasured.

## Local activation and postponed scope

Normal publication and application allocations remain blocked. Before approval for normal activation, complete Phase 11B, reconcile enabled methods against checkout and settlement, obtain separate approval for the protected migration manifest, apply the approved migration sequence to the intended local schema, and provision explicit admin permissions and verified catalogue and shipping data.

Phase 10 remains postponed. Combo cancellation that requires stock restoration, individual component returns, component refunds and unsupported order-linked restocking remain blocked. Original allocation disposition and the owner’s unresolved refund policy details remain future scope. Existing ordinary paths retain regression coverage.

## Browser and reconciliation evidence

Chrome ran the same admin-created offer through discovery, configuration, cart, guest COD, invoice and dispatch at 1440, 768 and 390 pixels. The fixture used normal admin HTTP endpoints for authoring, media and positive allocations after validating the disposable database identity. It exercised the publication rejection before seeding the active offer for customer testing. It supplied a valid fixture address to the checkout page and created a separate ordinary COD order through the same local APIs. Dedicated browser runs also covered storefront listing, configuration, mixed carts, stale quotations, insufficient allocations, order history and tracking. Registered COD and guest-to-registered merging passed through real HTTP APIs in disposable MySQL.

Each browser order charged LKR 6,500.00 base plus LKR 500.25 for the selected variant. The configured total was LKR 7,000.25. Two 0.5 kg components and 250 g of packaging gave 1.25 kg per combo. Delivery was LKR 60.00 and the order and PDF invoice both showed LKR 7,060.25. The mixed-cart fixture verified a two-combo subtotal of LKR 12,000.00, LKR 16,500.00 merchandise total including an ordinary item, a 3 kg shipment and frozen component allocations summing to the combo subtotal. Its registered checkout verified that the LKR 450.00 discount applied only to the ordinary item.

The following stock balances cover the three browser orders at the assigned location, Catalogue online.

| SKU | Physical before and after | Reserved before and after | Dedicated before and after |
| --- | --- | --- | --- |
| CAT0, unselected alternative | 95 → 95 | 0 → 0 | 5 → 5 |
| TWO-ALT-0, selected | 19 → 16 | 0 → 0 | 5 → 2 |
| CAT1, selected | 93 → 90 | 0 → 0 | 5 → 2 |

Each purchase wrote two physical sale movements. Dispatch left that count unchanged. The mixed fixture separately verified two allocation events for the two selected components and proved that stock remained unchanged on rollback or when no single location could fulfil aggregate demand. Fixtures with existing reservations proved that ordinary checkout could consume only the general sellable pool.

## Phase 11A changes

The application edits are in `deliveryController.js`, `guestCheckoutController.js`, `invoiceController.js`, `orderStatusController.js` and `orderPresentation.js`. Test additions are in `comboOfferCatalogue.mysql.test.js`, `comboOrderPresentation.js` and `comboAcceptanceBrowser.mjs`. This report is the only documentation addition. The active checkout contains the accumulated work from earlier phases. Its tracked diff shows 58 files, 1,483 additions and 451 deletions. Git also reports 94 untracked files, which include earlier work and this phase’s additions. Nothing was staged.

## Test results and acceptance decision

| Run | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Full backend, final rerun | 1,667 | 5 | 26 |
| Disposable MySQL Combo Offers, including Chrome | 34 | 0 | 0 |
| Disposable MySQL gateway and PAYable regression | 200 | 0 | 0 |
| Focused controller and homepage rerun | 55 | 0 | 0 |
| Customer frontend | 227 | 0 | 17 |
| Admin frontend | 39 | 0 | 4 |

The customer and admin production builds passed. Customer static generation used an isolated synthetic SEO catalogue. The backend suite covered address, inventory, checkout, invoice and warranty regressions. `git diff --check` passed. Suite totals overlap.

- **Pre-existing failure.** The Colombo date-window test fails on both the current tree and a clean HEAD archive. The protected staging runner test passes in the clean HEAD archive.
- **New migration-manifest failure.** The protected staging runner rejects the changed migration directory because it pins the exact names and file contents. Local disposable migration tests pass. The protected manifest awaits separate release approval.
- **Environmental limitations.** Three failures in the default backend command require an explicitly provisioned MySQL socket. The dedicated gateway harness passed all 200 checks. A transient disk-space failure in the earlier homepage upload run cleared on the final full rerun with `TMPDIR=/tmp`.
- **Fixed regressions.** The misplaced strict-mode directives and ordinary tracking-email payload changes passed in the focused and final full reruns.

**Phase 11A status is PARTIAL.** The local COD workflow passed across all three Chrome viewports. Protected payment stock compatibility and the migration manifest remain activation blockers.

Phase 11A made no Phase 10, PAYable, gateway flag, staging or production changes. Browser requests stayed on loopback, external email and payment requests were suppressed, and only disposable databases were created or migrated. Normal public activation and positive allocations remain blocked. No development database reset or migration, commit or push was performed.
