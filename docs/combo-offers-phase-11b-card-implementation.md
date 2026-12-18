# Combo Offers card integration and staging readiness

## Implementation

Guest and registered quote and order creation use the existing payment prices for ordinary products and configured selling prices for combos. Ordinary card capacity now deducts reserved quantities and unconverted dedicated allocations. The locked checkout path and released ordinary reservation check use `stockAvailability.js`. Existing ordinary reservation records still represent the aggregate held on each physical stock row.

Combo card checkout uses the existing quotation fingerprints and checkout idempotency. It requires the existing payment eligibility checks and explicit combo-card admission. Only the socket-verified disposable harness currently grants that admission. The existing customer payment controls respect the backend's capability signal. Production and staging exposure remains blocked by the existing catalogue, allocation and checkout safeguards.

At creation, single-location aggregate combo sourcing is rechecked under physical stock and dedicated allocation locks. Each combo component reduces its original allocation and contributes to the aggregate reservation on that stock row. Physical stock stays unchanged. The new attribution table retains order, combo line, component item, product, variant, original allocation, stock row, location, quantity, lifecycle state, conversion number and timestamps. Append-only allocation event keys identify each conversion or restoration. An ordinary item sharing a physical stock row contributes to the same aggregate reservation. Its quantity is the remainder after the linked combo contributions.

Existing PAYable evidence verification and attempt state govern settlement. Success consumes the aggregate stock reservation, writes the standard physical sale movement per stock row, and marks the component links consumed in the same transaction. It leaves the converted allocations untouched. Invoice settlement and the payment outbox use the existing path. A verified terminal failure restores only eligible original allocations, decrements reserved stock and leaves physical stock unchanged. When the original allocation is ineligible, verified terminal recovery releases its units into general sellable stock if the original stock row, active online location, product, variant and inventory balance remain valid. The allocation balance stays unchanged and an append-only event records the released units. Unverifiable stock stays reserved for reconciliation. A fallback-released reservation requires a new checkout and cannot be reacquired through the old attempt. A released replacement must pass the existing terminal history and quotation checks, plus separate general and original dedicated capacity checks. It reconverts only the original allocations.

The protected files touched are `customerCheckoutController.js`, `guestCheckoutController.js`, `gatewayStockReservationService.js`, `gatewaySettlementService.js` and `gatewayReplacement.js`. The change also updates combo checkout, the disposable admission gate, the customer cart capability, the customer checkout UI and the acceptance fixtures. Provider authentication, signature verification, webhook contract, credentials, live payment configuration and Phase 10 operations remain unchanged.

## Migration inventory and integrity

The ten reviewed additions, in execution order, are as follows.

1. `20261217150000-create-combo-offers.js`
2. `20261217160000-add-combo-authoring-permissions.js`
3. `20261217161000-allow-atomic-combo-component-reordering.js`
4. `20261217162000-add-combo-homepage-placement.js`
5. `20261217163000-add-combo-variant-image.js`
6. `20261217164000-create-combo-cart-lines.js`
7. `20261217165000-add-combo-packaging-weight.js`
8. `20261217166000-create-combo-order-snapshots.js`
9. `20261217167000-create-combo-card-reservation-components.js`
10. `20261217170000-create-combo-card-general-release-events.js`

The protected digest for the 169 historical files remains `9d2aa7a4b379f29746fa96274a35377d352f28df855ac82be97c9d5ac3fa553d`. The runner hashes each sorted filename, NUL byte, file contents and NUL byte. For the current 179 files, the proposed digest is `c6a86fff8343082250ab7b953a2ef8fa382e297b16c90ad021fdeac6bb336aa7`. Append the ten explicit names after the historical fourteen gateway entries. Keep the 155-file legacy count. Add a dedicated release branch that accepts only the complete ten-file suffix after a verified 169-entry ledger, with preflight and postflight schema assertions and a one-use marker. The historical runner paths must remain bound to the historical gateway inventory. The protected manifest and apply logic remain untouched pending separate approval.

A fresh socket-only MySQL 9.4 replay with the existing initial roles seeder after the roles-table migration applied all **179 migrations**, including the attribution and general-release event tables. The replay verified preservation of historical tables and roles, twelve added tables, 185 foreign keys, installed Combo Offers permissions, orphan order-line rejection and the existing snapshot/allocation triggers. The catalogue fixture exercises the ten migrations against the synchronized pre-combo schema, including empty rollback and reapply. The attribution migration refuses to drop a populated history table.

## Proposed staging release sequence

**Hold staging deployment and combo card activation.** This run grants card admission only in the disposable fixture. The existing socket-only restrictions on positive allocation writes remain active. A protected release needs approval for a scoped staging admission design, schema enforcement, and an authenticated terminal-finality integration for the selected existing sandbox transport. The simulated test uses independent terminal proof supplied by the fixture. No staging verifier or credentials were wired as part of this implementation.

1. Review the accumulated working-tree diff and untracked migration and fixture files. Isolate the release after approval before creating a commit. Approve the exact manifest, checksum, runner branch and staging unit of release separately.
2. Rehearse the migration on a disposable copy on the hosted MariaDB version, with the same SQL mode, charset, privileges and schema shape. Verify InnoDB, parent keys, check constraints, triggers and the populated history rollback refusal. Confirm the staging writer and migration roles remain separate.
3. Confirm target identity and a restorable, access-restricted database backup. Stop Passenger writers, scheduled tasks and admin imports before the final backup. Record the code version, ledger, inventory and schema identifiers alongside the backup. Validate restoration into a disposable target before production-like data is affected.
4. Validate the approved runner in inspect mode against the exact ledger and expected ten pending migrations. Apply only after separate release approval. Verify all ten ledger rows, the new tables and constraints, inventory totals and runtime startup before allowing writes.
5. Grant only the required `combo_offers.*` permissions to staging test roles. Allocation operators also need `inventory.view` and `inventory.update`. A separate authorized payment-review role must run any verified terminal recovery. Keep live and disabled payment methods off. Use the approved existing sandbox config, callback origin and suppressed mail transport, with no access to live credentials.
6. For the approved cohort, exercise guest and registered fixed, configurable, five-component and mixed card orders. Verify amount, reservation conversion and signed success, invoice and single outbox record. Exercise abandoned browser return, verified terminal failure, duplicate and conflicting evidence, late success, released replacement and concurrent stock contention. Reconcile physical, reserved, dedicated and general inventory against movement and audit records.
7. For an application rollback, close admission and quiesce writers before returning to prior compatible code. Preserve settlement service for in-flight card orders until reconciled. A migration interruption requires retaining the marker and ledger and reviewing the exact schema state. With persisted history, recover using the verified backup and a reviewed transaction-reconciliation plan. Dropping reservation or order history is outside rollback scope.

No staging or development database was migrated and no genuine payment, refund, deployment, commit or push occurred.

## Local acceptance results

| Run | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Full backend | 1,667 | 5 | 26 |
| Disposable MySQL Combo Offers, including Chrome | 35 | 0 | 0 |
| Disposable MySQL PAYable and gateway regression | 200 | 0 | 0 |
| Customer frontend | 227 | 0 | 17 |
| Admin frontend | 39 | 0 | 4 |

The full backend failures match Phase 11A. The Colombo date-window failure is pre-existing and reproduced on clean HEAD. Three tests require the disposable gateway socket, where all 200 gateway tests passed. The protected staging migration test rejects the unapproved 179-file set. The ordinary variant checkout regression initially detected a numeric field type change; the checkout updates now preserve the existing numeric contract and both focused tests passed on rerun.

The customer and admin production builds passed. The customer build used the existing isolated synthetic SEO catalogue procedure. The signed card fixture exercised guest mixed and registered combo orders, fixed and configurable selections, five components in an order containing multiple combos, concurrent ordinary and combo checkout, verified failure restoration, eligible general-stock fallback, manual reconciliation when stock eligibility is unverifiable, rollback, reacquisition, late success and duplicate settlement. It asserted the paid invoice and single outbox row. The independent gateway suite exercised the existing ordinary payment and retry paths. Chrome verified the existing storefront, configuration, mixed-cart and COD workflows. Card operations were exercised through HTTP and signed simulated settlement. A browser-to-provider checkout on a real staging sandbox remains unverified.

The mixed guest order total was **LKR 16,980.00**. On a physical stock row shared by two combo units and one ordinary item, the on-hand, reserved and dedicated balances moved from **92 / 0 / 8** to **92 / 3 / 6** at reservation, and **89 / 0 / 6** at consumption. The registered order and paid invoice each totalled **LKR 6,260.00**, and settlement created one outbox record despite replay.

The working-tree diff includes earlier uncommitted phases. The tracked diff is 61 files, 1,546 insertions and 511 deletions, plus 100 untracked files across all phases. The attached touched-files patch is against HEAD and includes previous work in those files. It is an inspection artifact for the release review. `git diff --check` passed.

### Per-file SHA-256

```text
dfe979da96b2e1676b47c0d1ad3168dfcc47250cc7ed295f09f4e9e4e6ace7b8  20261217150000-create-combo-offers.js
eab84902b91bb2ef23b11608d13428fb252875fab74badcf4b39a39f7220f96d  20261217160000-add-combo-authoring-permissions.js
901075145f2dda1d7fb950c499cab5e2326c36b257818eac8851a90236db332c  20261217161000-allow-atomic-combo-component-reordering.js
484685d291c69784dfb79100ff9d7348effb8aa65bf5f5ddd4aedbf25541d05d  20261217162000-add-combo-homepage-placement.js
848e87f957f838265d5980cf3caab9fec6ac8c7b5d7fa884b6faeb1e1c948bbb  20261217163000-add-combo-variant-image.js
42f87ef7fe28ee843ab9d71e73033cae47ab0c47ac90ae2288735d3411d26e24  20261217164000-create-combo-cart-lines.js
f200f78b8b8aa35f225a63ffea52ad79da0dc5efa66951218a6d44f70c6f2cb6  20261217165000-add-combo-packaging-weight.js
1533ab5bf9d96e55dda71c34576372fe08da3c24b848e3162a3ebec175a7fb41  20261217166000-create-combo-order-snapshots.js
b8484f30e960e889b2bd06107dc4766bbb367817ccf2002374f608904e2429f5  20261217167000-create-combo-card-reservation-components.js
18feb09e634a96700cb471fd5ed1326679874f8469af347b73633c6a21db2eff  20261217170000-create-combo-card-general-release-events.js
```

## Approved terminal recovery fallback

The disposable signed-evidence tests distinguish active restoration, general-stock release for inactive and archived offers, mixed disposition when one variant is disabled, and retained protection at an ineligible location. They also verify duplicate requests, overlapping ordinary reservation release on the same stock row, late success, transaction rollback, and no physical movement or increase during release. The general-release event is keyed by component order item and conversion number. The gateway recovery audit still identifies the verified terminal outcome and actor. No refund processing is involved.
