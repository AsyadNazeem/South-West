# Combo Offers Phase 5 — Admin API and pricing contract

Phase 5 adds admin authoring on `fix/payable-payment-lifecycle`. The catalogue, variant and stock models remain the sources of truth. Existing checkout, discounts, stock consumers and PAYable behavior remain in place. The application does not expose Combo Offers to customers.

## Permissions and endpoints

All routes are relative to `/api/admin/combo-offers`. Every request needs an existing authenticated admin session. Add the permissions with the Phase 5 migration and assign them explicitly through existing role administration. The migration inserts permission definitions and grants zero role links. Fresh default roles also receive zero Combo Offer grants. Use an authorized account to assign just the operations a role needs.

| Method and path | Required permission | Contract |
| --- | --- | --- |
| `GET /`, `GET /:id` | `combo_offers.view` | Paged list or a detail record with components, eligible variants and images. List filters include `search`, `status`, `page` and `pageSize`. |
| `POST /` | `combo_offers.create` | Create a draft. SKU, slug and name are required. LKR is the only currency. Base price can be omitted or set to null while drafting. |
| `PATCH /:id` | `combo_offers.update` | Update offer metadata with the current revision. Use the status route for lifecycle changes. |
| `POST /:id/duplicate` | `combo_offers.view` and `combo_offers.create` | Copy components, variant settings, description and price to a new draft with unique identifiers. A source revision can be supplied. The copy has no images, allocations or history. |
| `GET /products`, `GET /products/:itemId/variants` | `combo_offers.view` | Search and page the existing catalogue. Results include product images, specifications, shipping weight and warranty. Variant responses include attributes, colors, eligible status, exact-variant regular price, comparable cash price, and online sellable stock. The existing catalogue has product images, which serve as the fallback for variant previews. |
| `POST /:id/components`, `DELETE /:id/components/:componentId` | `combo_offers.update` | Add a catalogue item with `item_id`, or remove an unreferenced component. A simple product with one active default variant starts with that variant enabled. |
| `PUT /:id/components/order` | `combo_offers.update` | Pass every component once in `component_ids`. Stable component IDs survive reordering. |
| `PUT /:id/components/:componentId/variants` | `combo_offers.update` | Pass `variants` with `variant_id`, optional `is_enabled` and nonnegative `price_addition`. Omitted existing selections are disabled and retained. |
| `GET /:id/readiness`, `POST /:id/pricing-preview` | `combo_offers.view` | Return readiness issues or price a complete `selections` array of component and variant IDs. Prices are calculated by the backend. |
| `PATCH /:id/status` | `combo_offers.publish` | Authoring supports draft and inactive. Requests to set active return HTTP 409 with `COMBO_PUBLICATION_DISABLED`. |
| `POST /:id/archive` | `combo_offers.archive` | Terminal archival. Release any unused allocation first. Existing image and allocation history is retained. |
| `POST /:id/images` | `combo_offers.update` | Multipart `image`, `revision`, `role=cover` or `gallery`, and optional `alt_text`. A new cover replaces the previous cover. |
| `PUT /:id/images/order`, `PATCH /:id/images/:imageId`, `DELETE /:id/images/:imageId` | `combo_offers.update` | Send all gallery `image_ids` in order, edit alt text, or delete an image tied to this offer. Cover remains at position zero. |
| `GET /:id/images/:imageId/content` | `combo_offers.view` | Read authenticated WebP preview bytes. The offer must own the image record. |
| `GET /:id/inventory`, `GET /:id/allocations/:allocationId/events` | `combo_offers.view` and `inventory.view` | Read stock by variant/location and an offer-scoped cursor-paged allocation history. Repeat `variant_ids` to inspect complete dedicated combos for a particular choice. |
| `POST /:id/allocations` | `combo_offers.allocate_stock` and `inventory.update` | Send `operation`, `stock_id`, `eligible_variant_id`, `operation_key`, and quantity for allocate/increase/decrease. Release takes no quantity. The normal app returns HTTP 409 with `COMBO_ALLOCATION_DISABLED`. |

Updates and deletes require a `revision` in the request body. The API serializes authoring writes on the offer row and returns the latest revision. Revisions are opaque and may advance by more than one. A stale write returns HTTP 409 with `STALE_COMBO_REVISION` and the current revision. Allocation writes use their own lock order and idempotency key. They remain authorized only on the existing verified disposable, socket-only database path. Publication has no environment override.

### Example bodies

Create a draft with `POST /`.

```json
{"sku":"CAMPING-COMBO","slug":"camping-combo","name":"Camping Combo","base_price":"6000.00","currency":"LKR"}
```

A typical response has HTTP 201 and `data` containing the offer ID, normalized fields, `status: "draft"`, `revision`, and audit fields. Mutation results include `data.id`, `data.revision` and `data.status` so a client can issue the next write.

Price a choice by sending `POST /:id/pricing-preview`.

```json
{"selections":[{"component_id":"3","variant_id":"91"},{"component_id":"4","variant_id":"112"}]}
```

At a base of LKR 6,000 and additions of LKR 0 and 1,000, `data.configured_price` is `"7000.00"`. If the other power-bank addition choices are LKR 0 and 2,000, the range is `"6000.00"` to `"8000.00"`. All combo arithmetic uses integer cents. The preview includes each variant's regular reference and comparable standalone cash price. The latter reflects current automatic discounts and uses the lower of regular and valid standalone cash prices. Comparison excludes delivery and coupons. If any selected variant lacks a reliable price, or the bundle offers no positive saving, `savings` is null. Future combo checkout must retain `additional_discounts_allowed: false`.

Readiness separately requires two to five distinct products, stable order, positive base price, active products and enabled eligible variants, a valid exact-variant reference price, verified shipping weight and a readable cover. A ready result still returns `publication_enabled: false`. Inventory results distinguish physical, reserved, generally sellable and offer-dedicated units. Configured availability counts complete combinations within each eligible online location. A configured count cannot enable purchasing.

## Images and rollout

The existing image validation and conversion pipeline accepts image files up to 5 MiB and verifies JPEG or PNG content and MIME. Images are stored as UUID WebP files in a private sibling of the existing upload root. The admin preview uses a same-origin authenticated URL and returns dimensions, content type and byte size. Media identifiers are selected through the offer and image IDs, and clients cannot supply storage paths. The public upload mount serves only the existing upload root. The gallery is capped at nine images plus one cover.

Cover replacement and deletion unlink private files only after a successful commit and a global combo image reference check. Archived rows retain their media and remain read-only. Rejected uploads clean up temporary or unattached files. A filesystem or process failure can leave an orphan for operational review. If a future phase allows order snapshots to reference private image keys, extend the cleanup reference check before that feature is enabled.

Apply the previous combo schema and then the Phase 5 permission and ordering migrations on an approved target. The ordering migration retains Phase 3's five-component cap with a transactionally maintained count. Reordering clears positions briefly inside the transaction because MySQL enforces unique positions immediately. The final order is written before commit. Schedule DDL with authoring quiesced. Permission rollback refuses while explicit role links exist, and ordering rollback refuses if any component lacks a final position.

The existing protected PAYable stock reservation blocker remains. Phase 6 can build the admin frontend against these contracts with publication and nonzero normal allocations still blocked.

## Files and verification

- New backend files are `config/comboOfferPermissions.js`, `controllers/comboOfferController.js`, `routes/comboOfferRoutes.js`, `services/comboOfferAuthoring.js`, `services/comboOfferPricing.js`, `services/comboOfferImages.js`, `tests/comboOfferAdmin.mysql.test.js`, and the two `2026121716*` migrations under `Backend/src`.
- Modified files are `.gitignore`, `Backend/src/app.js`, `Backend/src/middleware/uploadMiddleware.js`, `Backend/src/models/ComboOfferItem.js`, `Backend/src/services/comboStockAllocation.js` and `Backend/scripts/run-combo-disposable-mysql.sh`.
- The disposable Combo Offers runner passed 22 tests. This includes authenticated HTTP, explicit grants, variant and image authoring, revision races, price previews, controlled stock operations, gates and migration rollback and reapply.
- The focused backend regressions passed 214 tests. The existing disposable checkout, reservation and payment suite passed 200 tests. All three runs had zero failures and zero skips.
