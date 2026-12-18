# Combo Offers Phase 6 — Admin Marketing

The **Marketing → Combo Offers** navigation uses the existing sidebar and authorization guards. List and detail require `combo_offers.view`. Draft creation requires `combo_offers.create`. Editing requires view and update. Duplication requires view and create. Archive and status changes use their dedicated permissions. Detailed inventory and allocation history also require `inventory.view`. The unavailable stock controls are shown only to users with both `combo_offers.allocate_stock` and `inventory.update`. Roles must receive these permissions explicitly through the existing access controls. Nothing in Phase 6 assigns grants.

| Page | URL | Highlights |
| --- | --- | --- |
| Listing | `/admin/marketing/combo-offers` | Server-side search, filters and pagination. Cover, base and configured range, example savings for the default eligible selection, dedicated availability, status, actions. |
| Create | `/admin/marketing/combo-offers/create` | Validates basic information and creates an incomplete draft. |
| Details | `/admin/marketing/combo-offers/:id` | Read-only offer, product and variant data, images, pricing, allocation history, readiness and user/timestamp audit fields. |
| Edit | `/admin/marketing/combo-offers/:id/edit` | Sections retain unsaved input during navigation. Product add/remove and keyboard or drag reorder use revision-checked APIs. Variant edits save per component. Images upload with progress and provide gallery ordering, cover selection, alternative text and removal. |

Pricing, allocations, and readiness are server results. The preview recalculates when the saved revision or selected variants change, and identifies when local changes are unsaved. It displays both the regular reference total and the comparable cash total, and shows a percentage only for a positive server-provided saving. The listing uses bounded, cancellable enrichment requests for the visible page. Inventory data is retrieved only with the required permission. Configured quantity comes from dedicated balances. Publication and normal-app allocation controls stay disabled.

Authenticated image previews are fetched as blobs using the existing admin client. Preview paths are restricted to the admin content endpoint, bearer tokens stay in headers, and object URLs are revoked on replacement or unmount. The cover selection API promotes the owned gallery record and moves the previous cover to that gallery slot when present. It reuses existing image files. JPG and PNG upload with the existing 5 MiB maximum.

The small additive API changes are variant SKU matching in `GET /products`, the `regular_price_from` field in product results, `reference_total` in pricing previews, and `PUT /:id/images/:imageId/cover` with a revision. These changes introduce no schema changes. Publication and allocation gates stay authoritative on the server.

Revision conflicts keep local input until reload. Reload applies the latest server state and preserves local metadata fields that the server did not also edit. If both administrators edited the same field, the form displays the server value and retains the local value separately for review. Reload asks before clearing unsaved variant or image edits, which cannot safely be merged. The existing authenticated client handles expired sessions. The edit page also confirms before navigation with pending local changes.

## Verification

The admin production build can target a temporary directory and use a same-origin API.

```sh
admin_dist="$(mktemp -d /tmp/sw-phase6-admin.XXXXXX)"
(cd Frontend/Admin && VITE_API_URL=/api npm run build -- --outDir "$admin_dist")
(cd Frontend/Admin && node --test)
COMBO_ADMIN_DIST="$admin_dist" CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  Backend/scripts/run-combo-disposable-mysql.sh
```

Set `COMBO_ADMIN_SCREENSHOTS` to a writable directory when capturing screenshots. The browser test serves the built admin, real authenticated HTTP routes, and temporary image storage on loopback. All records and role assignments exist in disposable MySQL only. The browser checks UI access with a viewer and an account without Combo Offers permission. The isolated test is distinct from the existing fixture-backed browser suites in the admin package.

The protected reservation compatibility blocker remains. Keep publication and normal allocations blocked for any next phase. Phase 7 should address the remaining enablement decision before customer-facing checkout is considered.

## Results and scope

- The real API and disposable MySQL suite passed 23 tests, including Chrome at 1440 × 1000, 820 × 1080 and 390 × 844. The browser verified role and route access, filtered listing, client and server validation, draft creation, two and five components, keyboard and drag reordering, variant surcharges, price preview, cover and gallery workflows, stock and history display, blocked actions, duplication, archival and stale revision recovery.
- The admin test runner passed 39 tests. Four existing opt-in browser tests outside Combo Offers were skipped. The focused backend regression run passed 214 tests. The admin production build and the Git whitespace check passed.
- Phase 6 adds 13 files and changes 7 existing files. New files include the admin API client, listing and workspace pages, their product, variant, image, preview and review components, style and helper files, the helper tests, the real API browser fixture, and this report. Existing changes are confined to the admin router and sidebar, combo authoring, pricing, controller and routes, and the disposable combo admin test.
- The development database still needs separate approval before the existing Combo Offers migrations are applied. Production and staging were untouched. All test permission assignments were disposable.
