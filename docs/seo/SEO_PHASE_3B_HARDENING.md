# South West SEO Phase 3B hardening

December 4, 2026. The isolated storefront exposed all 228 products in the saved catalog within three clicks from Home. The earlier build required up to 13 clicks. This pass used the existing uncommitted Phase 3B working tree at revision `70f866f`.

**Release gate remains open.** The public listing request returned HTTP 200 with an HTML “One moment, please...” page. The strict generator stopped while reading the response. A fresh verification of the public catalog, the production database query plan and the hosted crawler experience is still required.

## Product discovery

The static and Vue Shop listings previously exposed only Previous and Next. Both now provide real, labelled numbered anchors, mark the current page and retain Previous and Next. Every page in the 12-page snapshot has a direct link from the first Shop page. Links wrap at mobile widths. Larger catalogs link the pages in the current block plus the start of every block and the last page. This bounds the number of anchors and allows one extra click for a large catalog. A regression exercised reachability at the 5,000-page route limit.

The independent HTML parser followed links from Home without consulting the sitemap. It compared discovery with the separate saved catalog path export and verified page membership in UUID order, anchor destinations, current-page labels, neighbouring pages, product file existence and canonical metadata.

| Crawl measurement | Observed |
|---|---:|
| Expected / discovered | 228 / 228 |
| Listing pages | 12 |
| Maximum clicks from Home | 3 |
| Missing / duplicated product links | 0 / 0 |
| Broken links on the discovery path | 0 |
| Listing order, pagination or metadata discrepancies | 0 |

## Campaign attribution and indexing

Apache previously served the filtered shell for every query on Shop and redirected every queried numbered page to Shop. Vue also redirected queried numbered pages. The analytics service omitted numbered page views and discarded the two click identifiers.

The five requested parameters, plus the already supported `utm_term` and `utm_content`, now retain the landing path and query in the browser. Apache returns the listing HTML with HTTP 200 and a single query-free canonical for that specific page. Vue keeps the same canonical and index policy. Ordinary pagination links stay clean. The application retains supported attribution values in session storage and includes the approved fields on consented page views. The tests inspect local storage behaviour and the emitted event payload. Delivery to an external analytics property requires a separate acceptance check.

A real filter mixed with tracking still receives the filtered experience and noindex policy. A numbered path with a filter redirects to Shop carrying the query. The path-form URLs are the intended campaign destinations. The existing legacy `?page=N` alias accepts the page parameter alone.

## Backend compatibility

The numbered query formerly tolerated invalid limits and combinations that silently conflicted with deterministic ordering. It now accepts a valid catalog page, pagination enabled, the default or literal limit of 20, and optional relevance sort. Conflicting sorts, filters, cursors, seeds, repeated values and unexpected parameters are rejected in numbered mode. The existing cursor path keeps its query and response contract.

The numbered query sorts eligible rows by public UUID and then item ID. It reads one extra row for Next and obtains the total from the same eligible row set using a window count. The existing formatter restores SQL order after loading associations. A loss of eligibility during hydration returns a retryable 503. A past-end page returns an empty result and Vue renders the page-unavailable state.

A socket-only MySQL 9.4 instance exercised the actual application query with 42 synthetic rows, one inactive. Pages contained 20, 20, 1 and 0 products. All 41 eligible IDs appeared exactly once in the expected order. The same fixture returned the full filtered sequence using price sort and a continuation cursor. Catalog updates between separate requests can still shift offsets. The production database version, execution plan and latency under its actual indexes and catalog size require verification.

## Publication and recovery

Previously, a nonempty early terminal API response could produce an internally consistent sitemap, product directory and shortened set of Shop pages. The publisher would retire the remaining numbered files. Strict generation now also rejects repeated product URLs and contradictory terminal cursor metadata.

Before replacing files, the refresh publisher and full release preparation compare the proposed product paths with those already present in the published sitemap and Shop anchors. Any omission stops publication unless an independently reviewed JSON inventory matches the entire proposed set. This catches removals concealed by equal counts or additions elsewhere. An operator must obtain the independent inventory from a trusted catalog source. Copying it from the candidate would defeat the check. On a first publication without an earlier catalog, independently verifying the initial inventory remains essential. This comparison can detect loss of known products. Visibility of newly created products still depends on the catalog source.

The ordinary refresh uses its existing locks, shell identity checks, checksummed backups and transaction journal. It leaves old individual product snapshots and sitemap management to the existing release process. The release preparation backs up the old managed files and preserves the reviewed cPanel handler.

| Rehearsal using disposable files | Result |
|---|---|
| Full 228-product refresh | Published 228 product snapshots and 12 listing updates |
| Apparently successful terminal response with 220 products | Rejected before mutation. The twelfth listing remained present |
| Same reduction with independently matched 220-path inventory | Retired page 12 and updated 11 listing pages |
| Interrupted mixed transaction | Reloaded the on-disk journal, restored changed and retired pages, removed the newly added page |
| Full release preparation and restore preview | Prepared a private package over the previous reviewed Phase 3B rewrite configuration and restored the checksummed managed backup to a private directory |

New recovery code retains support for existing product-only journals. Finish pending transactions with the matching publisher and recovery tools before changing releases. Keep the recorded shell and assets available during recovery. The recovery command handles interrupted transactions. Reverting a completed release uses its release backup.

## Verification

The build used a separate workspace, the normal production build command, production API base URL and strict refresh mode. After the public endpoint returned HTML, the successful build replayed the saved product and variant snapshots through the generator. The independent list of expected paths came from the earlier separate API traversal. The build generated 228 product snapshots, 12 Shop pages and 240 sitemap URLs. It passed the release file inventory. No new production catalog count was established.

| Suite | Passed |
|---|---:|
| Customer, including actual Chrome and loopback Apache | 178 |
| Backend storefront and responsive image metadata | 44 |
| Publication, deployment guard, identity and recovery | 89 |
| Hosting and release configuration | 21 |
| **Total** | **332** |

The Customer run had zero skips. Desktop (1,280 px) and mobile (375 px) tests ran with JavaScript on and off. They exercised numbered, Previous and Next links, reload, browser history, last-page membership, overflow, middle-click product navigation, filters, price sorting and cursor continuation. Browser API responses used page-specific fixtures. HTTP tests exercised the Apache rewrite rules, canonical metadata, filter and tracking combinations, invalid pages and the public sitemap destinations. Apache simulated trusted TLS termination on a second loopback listener. The generator suite was also repeated after adding the contradictory-terminal-response regression. The refresh wrapper passed Bash syntax validation. The host lacked the Linux flock executable, so the complete shell wrapper still needs a Linux staging run.

## Files changed by this pass

Paths below are relative to the repository.

| Area | Files |
|---|---|
| Backend | `Backend/src/controllers/storeProductController.js`, `Backend/src/utils/storeProductListingQuery.js`, `Backend/src/tests/storeProductListingQuery.test.js`, `Backend/src/tests/storeProductStockVisibility.test.js` |
| Customer routes and UI | `Frontend/Customer/src/utils/shopPagination.js`, `Frontend/Customer/src/pages/footer/StoreListing.vue`, `Frontend/Customer/src/router/index.js`, `Frontend/Customer/src/services/analytics.js` |
| Serving and generation | `Frontend/Customer/public/.htaccess`, `Frontend/Customer/scripts/shopPages.mjs`, `Frontend/Customer/scripts/shop_crawl.py`, `Frontend/Customer/scripts/generate-sitemap.mjs` |
| Publication and recovery | `Frontend/Customer/scripts/catalog_completeness.py`, `Frontend/Customer/scripts/refresh-product-seo.py`, `Frontend/Customer/scripts/refresh-product-seo.sh`, `Frontend/Customer/scripts/product_seo_recovery.py`, `Frontend/Customer/tools/customer_release.py`, `Frontend/Customer/tools/hosting_config.py` |
| Customer regressions | `Frontend/Customer/tests/seoAnalytics.test.mjs`, `Frontend/Customer/tests/servingSeo.test.mjs`, `Frontend/Customer/tests/shopPages.test.mjs`, `Frontend/Customer/tests/shopPagination-browser.test.mjs`, `Frontend/Customer/tests/shop_publication_test.py`, `Frontend/Customer/tests/sitemapGeneration.test.mjs` |
| Documentation | `Frontend/Customer/tools/PRODUCT_SEO_OPERATIONS.md`, `docs/seo/SEO_PHASE_3B_HARDENING.md` |

## Deployment prerequisites and rollback

1. Verify the authorised build environment receives JSON from the catalog and variants endpoints. Obtain an independent, current eligible-product inventory. Preserve the documented Google crawler access fix and verify origin and image access using the existing incident procedure.
2. On staging with the production database engine, verify window-function support and inspect the numbered query plan and latency on first and deep pages. Exercise the existing cursor clients. Release the compatible backend before enabling the new Vue storefront.
3. Build with `SW_SEO_STRICT_REFRESH=1`. Run `python3 scripts/shop_crawl.py dist --catalog /absolute/path/catalog.json` from Customer. Compare the first, middle and final mounted listings with the generated HTML. Verify the real CDN, canonical, redirect, campaign and analytics-consent behaviour.
4. Run the existing refresh wrapper in dry-run mode on Linux. For an intentional removal, supply `--reviewed-catalog /absolute/path/catalog.json` using the independently verified full inventory. Include the new completeness module, crawler, generator and current recovery tools in the release. Prepare and verify the private release backup, restore preview and merged hosting configuration. Coordinate sitemap publication after approved removals. Only an authorised operator should activate the reviewed release using the existing deployment guard.
5. For an interruption, run the existing wrapper with `--recover-only` against the same shell, recovery directory and locks. For rollback after activation, restore the previous verified managed release, assets, listing pages and hosting configuration together using the guarded procedure. Recheck discovery, canonical URLs, crawler access and existing cursor browsing before resuming scheduled refreshes.

All publication and database exercises in this pass used disposable local targets. There was no commit, push, deployment, production database access, cron change or live API hosting change.
