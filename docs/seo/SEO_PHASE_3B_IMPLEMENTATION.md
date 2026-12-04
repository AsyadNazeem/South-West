# SEO Phase 3B — Shop discovery

## Implementation and baseline

Local implementation, December 4, 2026. Production activation requires separate approval. The independent public API traversal returned **228 eligible product URLs**. Starting at the generated homepage, the HTML crawl found **all 228 across 12 Shop pages**.

The repository was `~/Developer/South-West`, on `integration/complete-project`, at `70f866fda8f7ce4b6ede677c18b55f2271b78d87`. HEAD remained there. The initial index had no staged changes. The pre-existing modified Customer sitemap and the untracked specification review workbook and crawler incident report were preserved. No AGENTS.md was found. No Admin, bulk import, database schema, production hosting or cron changes were made.

## Previous architecture and design decisions

- Home, navigation menus, directories and shared product cards lived in Vue. The Homepage build had an empty app container. Shop's initial HTML had a heading and an instruction to enable JavaScript. Valid product image and name RouterLinks appeared after Vue mounted. The product breadcrumb already linked to Shop. Load More requested another API cursor without creating a URL.
- The public listing endpoint filters active products by valid images, eligible variants and effective selling prices. Stock availability is a separate attribute. Its default relevance ordering uses a shuffle seed and a tiebreaker. Cursors bind to the seed, query fingerprint and sort position. Neither a cursor nor a random relevance order identifies a permanent page.
- The generator already traversed the public catalog and retrieved variants for Phase 3A. Phase 3B reuses both. No extra variant, related-product or listing-specific catalog fetch is needed during generation.
- Live Shop uses an opt-in numbered mode on the existing public endpoint. It orders by public UUID with item ID as a tiebreaker. Static generation sorts the same UUIDs and groups 20 per page, matching the previous Shop batch size. A single bounded offset query supports a deep direct visit. Existing API callers retain their cursor contract.
- Product images and names use native anchors for valid public URLs. A record without a valid URL uses a non-link wrapper. Wishlist, cart and gallery controls remain siblings of the links. Related products retain the existing endpoint and ranking. Invalid URLs, the current item and duplicate IDs are omitted. Static related links and editorial category/brand pages are deferred.
- Category and brand directory cards keep their existing filter destinations. The homepage brand tiles now link to their existing homepage filter. No new indexable filter taxonomy was introduced.

## URLs and content

| Request | Result |
|---|---|
| `/shop` | Canonical first page |
| `/shop/page/2` through the last generated page | Server-served listing, self-canonical, index/follow |
| `/shop/page/1` and `/shop?page=1` | Redirect to `/shop` |
| `/shop?page=2` | Redirect to the path-form URL |
| Invalid, repeated or out-of-range page | Invalid values and absent backing files return HTTP 404 at Apache. A positive page alias can redirect before the final 404 |
| Shop with category, brand or sort query | Noindex filtered HTML followed by the existing live filtered listing |
| Homepage, Offers or directory with a query | Noindex browse shell. Vue restores the route content |
| Paginated Shop with a filter query | Returns to Shop with the query preserved |

Canonical pagination uses real previous/next anchors. The unfiltered Shop replaces append-only Load More with numbered navigation so reload and browser history preserve the page. Filtered Shop, sorting, Offers and the homepage keep cursor-based browsing. Valid product URLs still use the existing slug-plus-UUID helper. Search and other non-pagination interactions retain their existing routes.

A generated listing has one H1, breadcrumb, product names and links, and escaped images, prices and availability when backed by the Phase 3A offer. Static content occupies the Vue mount container and is replaced on mount. The homepage has a Shop anchor before Vue starts. Pagination pages are deliberately excluded from the sitemap. The existing sitemap contains canonical products and static destinations. Listing links supply the discovery path.

## Audit, performance and serving

| Measure | Observed |
|---|---:|
| Independently fetched public products and expected URLs | 228 |
| Discovered product URLs | 228 |
| Missing or orphan products | 0 |
| Duplicate products | 0 |
| Broken crawl links / invalid pagination / canonical mismatches | 0 / 0 / 0 |
| Unexpected generated listing files | 0 |
| Listing pages / deepest product click distance from homepage | 12 / 13 |
| Discovery coverage | 100% |
| Generated product snapshots / sitemap URLs | 228 / 240 |
| Listing HTML bytes, smallest / largest / total | 12,355 / 17,291 / 199,241 |
| Full build size | 19,262,060 bytes |
| Full strict build / refresh generation / local publication | 19.90 s / 12.25 s / 0.63 s |

The audit follows HTML anchors, then checks the product files and canonical metadata. It does not use JSON, structured data or sitemap links for navigation. A second traversal of the production public API used ten listing requests. The existing API caps a requested 100 records at 25. The normal build uses one variant request per product before retries. All 228 generated offers passed the publisher validator. Emitted JS totaled 611,423 bytes versus 609,561 in the previously available local build. This is an indicative size comparison rather than a controlled baseline build.

The production-style Vite build ran in a private copy with production public API settings. Live-catalog inputs came from read-only requests. Local Apache 2.4 served the actual repository rewrite rules, with two loopback listeners for HTTP and simulated trusted-proxy HTTPS. The hosting-specific LiteSpeed test remains a deployment prerequisite. The build inventory passed after excluding Finder metadata from the isolated source copy.

## Publication and recovery

The shell carries a layout version. The scheduled generator uses a fresh private staging directory. The publisher checks staging against the live shell, validates product offers, compares the sitemap product set to the generated product snapshots, then checks the listing crawl against that set. Validation requires exact product ordering, page boundaries, navigation and canonical metadata. Cursor failures, invalid active product paths, conflicting identities, missing pages and incomplete traversals fail before publication. An empty strict refresh cannot replace an existing catalog.

The journal allows the existing product filename grammar, `shop.html`, and numbered Shop backing files 2–5000. Only numbered Shop pages can be retired. Original bytes, permissions and checksums are recorded. Per-file checksum checks, directory and symlink checks, publisher and refresh locks, deployment coordination and frontend identity checks remain in force. Phase 3B does not extend the publisher to assets, filtered shells, .htaccess, Admin or the sitemap.

A disposable publication wrote 239 new files, updated the existing Shop landing and retired an obsolete page 13. A subsequent dry run found zero new or changed files. Recovery tests exercised changed, added and retired listing entries in one transaction. Readers can observe a brief mix of versions during multi-file publication. Individual replacements are atomic. The public API supplies no transactionally pinned catalog or independent total. The independent traversal agreed with this build, but concurrent catalog changes can alter successive reads. Re-run the crawl after publication.

## Changed files and regression risks

Paths are relative to the repository. Customer paths below are relative to `Frontend/Customer`.

| File | Purpose and review focus |
|---|---|
| `Backend/src/controllers/storeProductController.js` | Opt-in numbered Shop requests. Checks page shape, bounds, batch size and cursor incompatibility. Review existing cursor callers during rollout |
| `Backend/src/utils/storeProductListingQuery.js` | Stable public-ID ordering and parameterized offset through the existing eligibility query. Deep pages cost more than shallow ones |
| `Backend/src/tests/storeProductListingQuery.test.js`, `Backend/src/tests/storeProductStockVisibility.test.js` | Verify SQL parameters, invalid requests and the public response formatter |
| `index.html` | Declares the frontend listing format used for publisher compatibility |
| `public/.htaccess` | Numbered URLs, aliases, backing-file checks, noindex shell selection and missing-page handling. Requires LiteSpeed parity checks |
| `scripts/generate-sitemap.mjs` | Shares catalog and validated offer data; adds completeness checks |
| `scripts/shopPages.mjs` (new) | Deduplication, deterministic page composition, escaped HTML and metadata |
| `scripts/homepageStructuredData.mjs` | Adds initial Home → Shop navigation while preserving the Organization schema |
| `scripts/render-information.mjs` | Generates noindex shells for query results |
| `scripts/shop_crawl.py` (new) | Anchor-only crawl audit and staging validation. Expects the documented URL grammar |
| `scripts/refresh-product-seo.py` | Validates complete listings and journals only approved additions, changes and retirements |
| `scripts/product_seo_recovery.py` | Restores backed-up root listing files and recognizes listing retirement. Keep matching recovery code with active transactions |
| `src/utils/shopPagination.js` (new), `src/router/index.js` | Page bounds, paths, page-one normalization and runtime titles |
| `src/pages/footer/StoreListing.vue` | Separates numbered and cursor requests, handles stale responses, history and sort navigation |
| `src/components/products/ProductCard.vue` | Real product links and non-link fallback for incomplete catalog records |
| `src/components/products/SimilarProducts.vue` | Filters invalid, duplicate and self-referential results from the existing API |
| `src/components/home/HomeBrand.vue` | Native brand-filter links with the same destinations |
| `tools/customer_release.py` | Includes listing and query shells in checked payloads, backups and stale-file inventory |
| `tools/hosting_config.py` | Pins the reviewed Phase 3B rewrite configuration and recognizes the prior reviewed prefix. Retains cPanel handler checks |
| `tests/internalNavigation.test.mjs`, `tests/servingSeo.test.mjs`, `tests/sitemapGeneration.test.mjs` | Product links, actual HTTP behaviour and failed/incomplete cursor traversal |
| `tests/shopPages.test.mjs`, `tests/shopPagination-browser.test.mjs`, `tests/shop_publication_test.py` (new) | Page boundaries and mutations, browser interactions and journal recovery |
| `tools/PRODUCT_SEO_OPERATIONS.md` and this report | Operations, acceptance evidence and rollback scope |

## Deployment and rollback — operator procedure

1. Review the exact diff and preserve unrelated changes. Build a clean private checkout including `Frontend/shared`. Use the project's locked dependencies and the production public API setting. Run `SW_SEO_STRICT_REFRESH=1 npm run build` inside Customer. Exclude workstation metadata. Run the crawl and compare with a fresh public catalog traversal.
2. Release the backward-compatible backend change before the new Customer bundle. Verify `paginate=1&limit=20&catalogPage=2` returns different records from page one in UUID order, and exercise an existing cursor caller. No migration or data write is needed.
3. Use the existing Customer release preparation utility to validate the candidate against the live tree and prepare a private payload, checksum inventory and restorable backup. Preserve existing immutable assets needed by open tabs, the cPanel PHP handler, protected application directories and unrelated hosting files. Verify the release contains the two filtered shells, Shop landing, numbered backing files, product snapshots, homepage, app shell and correct bundles. Verify free space for a complete candidate, backups and future recovery transactions.
4. Prepare matching refresh source and recovery tools outside the document root. Use the existing guarded synchronous Customer activation procedure with both locks, frontend identity verification and a check for pending journals. Place immutable assets first and activate pages and the reviewed merged rewrite configuration as one coordinated release. Retire only owned obsolete listing files identified in the inventory. Preserve the original sitemap according to existing release policy. Do not change the API hosting configuration or cron schedule.
5. Run the existing refresh wrapper in dry-run mode. Check counts, public asset access and a no-JavaScript crawl on the hosting platform. Verify Shop pages 1, 2 and last, an out-of-range page, filters, direct product access, mobile layout and Search Console rendering. Run approved publication only after these checks.
6. For an interrupted refresh, keep matching code and journals in place and use the existing recover-only procedure under the locks. For a completed deployment rollback, use the guarded activation process to restore the prior verified Customer payload and merged configuration from backup, including retired pages. Remove only newly introduced files listed in the candidate inventory, after checksum checks. Restore the previous refresh tools after all pending transactions are resolved. The prior frontend can use the compatible backend. If reverting backend code, restore it last. Recheck HTTP behaviour and crawl the restored release.

Broader sitemap synchronization and stale product retirement remain Phase 3C. Category and brand editorial landing pages remain Phase 4. The preserved incident document is the source for the historical crawler block. This work did not independently revalidate Merchant Center totals, Search Console indexing or the production firewall.

## Automated acceptance results

| Suite | Command | Total | Passed | Failed | Skipped | Duration |
|---|---|---:|---:|---:|---:|---:|
| Customer, Chrome, SSR, generator and Apache | `node --test --test-concurrency=3 tests/*.test.mjs` | 175 | 175 | 0 | 0 | 29.43 s |
| Customer publisher, recovery, identity and deployment guard | `python3 -m unittest discover -s tests -p '*_test.py'` | 88 | 88 | 0 | 0 | 4.83 s |
| Customer hosting merge and public permission tools | `python3 -m unittest discover -s tools/tests` | 21 | 21 | 0 | 0 | 0.02 s |
| Backend storefront listing, pagination, brand, top-rated, visibility and image metadata | `NODE_ENV=test node --test src/tests/{store*,responsiveImageMetadata}.test.js` | 43 | 43 | 0 | 0 | 1.87 s |

The Customer suite ran in the isolated build with `CHROME_BIN` pointing to local Chrome, `PLAYWRIGHT_MODULE=playwright-core`, the public API build setting, and `SEO_TEST_HTTP` and `SEO_TEST_TLS` pointing to the two local Apache listeners. These variables matter because several existing tests otherwise skip. To reproduce the crawl, run `python3 scripts/shop_crawl.py dist --catalog paths.json`. The optional JSON array contains the verified canonical paths obtained by following the public API's seed and nextCursor until hasMore is false. The navigation source remains the homepage's HTML.

In separate release checks the candidate inventory verified 97 Vite bundle entries, 228 product snapshots and 106 public files. The rewrite digest matched the pinned candidate. With page 2 withheld from a copy of a valid stage, publication failed before changing a byte in any of the 339 simulated live files. No build warnings or errors remained in the final run. Earlier test setup failures involved a missing shared directory, an obsolete link assertion and native popup routing in the browser fixture. The final build included the shared frontend directory and the popup test used a real loopback document.

The browser tests covered initial HTML and mounted Shop at 375 and 1280 pixels, direct entry, reload, previous/next, back/forward, middle-click product navigation, clearing the static preview on mount, applied category/brand filters, sorting, cursor Load More and no horizontal overflow. Existing suites covered product metadata and variants, homepage responsive behaviour, account workflows and cart-related interactions using fixtures. Real account sign-in, production checkout/payment, external crawler behaviour and a live deployment were not exercised. Search filtering remains on the existing storefront and SQL paths; no dedicated production search journey or production SQL timing was measured.

**Status: COMPLETE WITH LIMITATIONS.** All local automated checks passed. Production LiteSpeed, actual cPanel activation permissions, disk and locks, API query timing, the first scheduled refresh and post-rollout crawl require operator verification.

## Final repository checks

git status --short --untracked-files=all

```text
 M Backend/src/controllers/storeProductController.js
 M Backend/src/tests/storeProductListingQuery.test.js
 M Backend/src/tests/storeProductStockVisibility.test.js
 M Backend/src/utils/storeProductListingQuery.js
 M Frontend/Customer/index.html
 M Frontend/Customer/public/.htaccess
 M Frontend/Customer/public/sitemap.xml
 M Frontend/Customer/scripts/generate-sitemap.mjs
 M Frontend/Customer/scripts/homepageStructuredData.mjs
 M Frontend/Customer/scripts/product_seo_recovery.py
 M Frontend/Customer/scripts/refresh-product-seo.py
 M Frontend/Customer/scripts/render-information.mjs
 M Frontend/Customer/src/components/home/HomeBrand.vue
 M Frontend/Customer/src/components/products/ProductCard.vue
 M Frontend/Customer/src/components/products/SimilarProducts.vue
 M Frontend/Customer/src/pages/footer/StoreListing.vue
 M Frontend/Customer/src/router/index.js
 M Frontend/Customer/tests/internalNavigation.test.mjs
 M Frontend/Customer/tests/servingSeo.test.mjs
 M Frontend/Customer/tests/sitemapGeneration.test.mjs
 M Frontend/Customer/tools/PRODUCT_SEO_OPERATIONS.md
 M Frontend/Customer/tools/customer_release.py
 M Frontend/Customer/tools/hosting_config.py
?? Frontend/Customer/scripts/shopPages.mjs
?? Frontend/Customer/scripts/shop_crawl.py
?? Frontend/Customer/src/utils/shopPagination.js
?? Frontend/Customer/tests/shopPages.test.mjs
?? Frontend/Customer/tests/shopPagination-browser.test.mjs
?? Frontend/Customer/tests/shop_publication_test.py
?? docs/Standard_Specifications_Review.xlsx
?? docs/seo/GOOGLE_CRAWLER_ACCESS_INCIDENT.md
?? docs/seo/SEO_PHASE_3B_IMPLEMENTATION.md
```

git diff --stat

```text
 Backend/src/controllers/storeProductController.js  |  18 ++--
 Backend/src/tests/storeProductListingQuery.test.js |  10 +++
 .../src/tests/storeProductStockVisibility.test.js  |  14 +++
 Backend/src/utils/storeProductListingQuery.js      |   6 +-
 Frontend/Customer/index.html                       |   1 +
 Frontend/Customer/public/.htaccess                 |  21 +++++
 Frontend/Customer/public/sitemap.xml               | 100 +++++++++++++++++++++
 Frontend/Customer/scripts/generate-sitemap.mjs     |  17 +++-
 .../Customer/scripts/homepageStructuredData.mjs    |   1 +
 Frontend/Customer/scripts/product_seo_recovery.py  |  48 ++++++----
 Frontend/Customer/scripts/refresh-product-seo.py   |  42 ++++++++-
 Frontend/Customer/scripts/render-information.mjs   |   4 +
 .../Customer/src/components/home/HomeBrand.vue     |  19 ++--
 .../src/components/products/ProductCard.vue        |  15 ++--
 .../src/components/products/SimilarProducts.vue    |   9 +-
 .../Customer/src/pages/footer/StoreListing.vue     |  45 ++++++++--
 Frontend/Customer/src/router/index.js              |   8 +-
 .../Customer/tests/internalNavigation.test.mjs     |   6 +-
 Frontend/Customer/tests/servingSeo.test.mjs        |  25 ++++++
 Frontend/Customer/tests/sitemapGeneration.test.mjs |  15 ++++
 Frontend/Customer/tools/PRODUCT_SEO_OPERATIONS.md  |   6 ++
 Frontend/Customer/tools/customer_release.py        |  37 ++++++--
 Frontend/Customer/tools/hosting_config.py          |   6 +-
 23 files changed, 406 insertions(+), 67 deletions(-)
```

