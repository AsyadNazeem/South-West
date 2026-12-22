> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# Phase 2 acceptance and production decision

**Production activation remains blocked** until the actual host preflight and isolated LiteSpeed rehearsal are signed off. Repository evidence below uses fixture data and local services.

| Requirement | Status | Evidence |
|---|---|---|
| Nine checksum errors resolved | PASS | 42/42 hosting and inventory checks. Exact approved transitions are pinned |
| Both original combo failures resolved | PASS | Featured flag and exact 600 × 480 thumbnail assertions pass |
| Homepage refresh reliability | PASS | Existing publisher validated 714 offers and committed the homepage refresh on a disposable root. Writer lock, failed generation and rollback were exercised |
| Offers freshness | PASS | PHP fixture verifies active offer, repricing, expiry, empty and unavailable responses |
| Additional default skips explained | PASS | The three added opt-in tests ran separately. All default skips are listed in the regression report |
| Customer regression suite | PASS | 241 passed, zero failed, 20 default skips. Targeted Chrome/PHP ran 6 additional focused cases |
| Combo catalogue suite | PASS | Full disposable MySQL and Chromium suite passed 12/12, with zero skips. Responsive storefront, configuration, mixed cart and checkout included |
| Production-mode build | PASS | 447 sitemap URLs, 306 parent products, 100 categories, 29 brands and 408 variants generated from synthetic fixtures |
| Gateway validation | PASS | Local Apache/PHP checks covered protected files, both landings, Offers, valid and invalid combos, variants and product redirects. Dual listeners passed Shop HTTP and www normalization |
| Structured data validation | PASS | Parent Product and BreadcrumbList checks plus 714 authoritative offer comparisons during strict validation |
| Sitemap validation | PASS | Unique absolute canonical, indexable entries, distinct titles and descriptions; 306 catalogue products discovered |
| Private route noindex | PASS | Isolated route and encoded parameter regression |
| Combo indexing policy | PASS | Conditional header preserved. Invalid and valid route fixtures verified |
| Variant indexing policy | PASS | 408 explicit variants with parent canonical and noindex. Direct file and malformed query rejected |
| Payment integrations | PASS | Disposable lifecycle 12/12, combined settlement and outbox 50/50, mixed-cart fixtures exercised |
| CAPI and Pixel | PASS | No integration changes and consent/deduplication regressions passed. No real events emitted |
| Media and feed files | PASS | No changes from this task. Hosting isolation retains its final rehearsal gate |
| Isolated LiteSpeed | BLOCKED | No local LiteSpeed runtime or authorised matching vhost. Follow the rehearsal runbook |
| Representative full catalogue | PASS | Full-size synthetic catalogue. Real inventory verification is part of operator preflight and rehearsal |
| Backup and rollback | PASS | Local guarded prepare and restore-preview plus scheduled publish/recovery rehearsed in disposable root |
| Production activation unexecuted | PASS | Candidate and all publication rehearsals used local fixture files only |

## Commands and artifacts

- Customer default suite used `npm test` from Frontend/Customer. The PHP and Chrome run used `node --test Frontend/Customer/tests/storefrontSeoCompletion.test.mjs Frontend/Customer/tests/informationPages.test.mjs` with SEO_TEST_PHP_CGI, CHROME_BIN, PLAYWRIGHT_MODULE and SEO_TEST_CUSTOMER_DIST.
- Hosting and inventory used `python3 -m unittest discover -s Frontend/Customer/tools/tests`. Scheduled publication tests used `python3 -m unittest discover -s Frontend/Customer/tests -p '*publication_test.py'`.
- Production-mode build used Vite with the SSR manifest, the information SSR entry, the standard sitemap generator and homepage writer. The private build logs record all generated counts. Strict refresh used the repository generator with SW_SEO_STRICT_REFRESH=1 and SW_SEO_VARIANT_SNAPSHOTS=1 before running the existing publisher with and without --publish against the disposable root.
- Payment and combo suites used the repository Node test files with distinct socket-only databases, networking disabled, and mocked payment and notification integrations.
- Guarded prepare and restore-preview used the exact recorded release file inventory via a temporary Git index and a disposable document root. The actual working tree and index were preserved.
- The [deployment runbook](SEO_PRODUCTION_DEPLOYMENT.md), [LiteSpeed rehearsal](SEO_LITESPEED_REHEARSAL.md) and [rollback guide](SEO_ROLLBACK_GUIDE.md) contain operator commands.

There is no database migration or Admin frontend deployment. Deploy the small Backend homepage query correction before Customer under the existing approved sequence.

## Local rehearsal artifacts

- Production fixture build — `/private/tmp/sw-seo2-build.hNLzsF3B/web`
- Guarded inventory — `/var/folders/cg/_mkjwj117hlfphbw13d82bpm0000gn/T/tmp.sSviBL7mL2/private-job/inventory.json`
- Guarded payload and backup checksums — `/var/folders/cg/_mkjwj117hlfphbw13d82bpm0000gn/T/tmp.sSviBL7mL2/private-job/payload-sha256.json` and `/var/folders/cg/_mkjwj117hlfphbw13d82bpm0000gn/T/tmp.sSviBL7mL2/private-job/backup-sha256.json`
- Restore preview — `/var/folders/cg/_mkjwj117hlfphbw13d82bpm0000gn/T/tmp.sSviBL7mL2/recovered`
- Local rewrite candidate SHA-256 — `5c823f1d92c1f8839c6ab3229b5102c3ae33564fc81e9abf98b3a53fa98b790e`

The manifest's live root is the disposable rehearsal directory. Its payload is built from fixture inventory and is suitable for local verification only. The rehearsal excluded a macOS .DS_Store from the temporary build output after the inventory guard rejected it.
