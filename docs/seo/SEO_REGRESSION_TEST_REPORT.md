> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# SEO regression verification

| Check | Outcome |
|---|---|
| Customer default suite before implementation | 239 passed, 0 failed, 17 skipped |
| Customer default suite after implementation | 241 passed, 0 failed, 20 skipped |
| Targeted homepage, collection, PHP and Chromium checks | 4 passed, 0 failed. Homepage content and catalogue links match before and after Vue at 320, 360, 390, 768, 1024 and 1440 px. No homepage horizontal overflow or captured JavaScript exceptions |
| Information-page Chrome suite | 2 passed. Seven static and hydrated information routes, page refresh, footer navigation, shared width and metadata at the six tested viewport widths |
| Isolated Apache/PHP checks | Utility route test passed. Clean Offers HTTP 200 with current product links. Filtered Offers returned HTTP 200 with noindex. Combo listing and known detail HTTP 200/noindex. Unknown and malformed combo detail HTTP 404/noindex |
| Selected Backend unit/integration regressions | 70 passed, 0 failed, 2 skipped. Checkout quotation, combo checkout/cart availability, PAYable orchestration, payment status, settlement conflict, outbox and landing/product routes |
| Disposable socket-only gateway lifecycle | 12 passed, 0 failed, 0 skipped |
| Disposable socket-only settlement and Meta purchase outbox | 50 passed, 0 failed, 0 skipped |
| Disposable socket-only combo catalogue | 6 passed, 3 failed, 3 skipped. Two underlying checks failed and the aggregate suite failed. See below |
| Python Shop/recovery publication tests | 7 passed, 0 failed |
| Python hosting and variant guard tests | 33 passed, 9 errors. Same nine errors with the archived pre-change Customer rewrite configuration |
| Production-mode fixture build | Passed. Seven information pages, 15 sitemap URLs, one parent product, one variant, two collection snapshots and static Shop/home. Production asset output and sitemap were directed to a private temporary directory |
| Sitemap and discovery | 15 unique URLs with expected canonicals, indexability and descriptions. Parent Product and BreadcrumbList JSON-LD passed. Offer matches fixture LKR 4290 and InStock. Variant uses noindex and parent canonical. Shop crawl found the complete fixture catalogue at link depth ≤2 |
| Syntax and whitespace | Both edited PHP files linted successfully. `git diff --check` passed |

## Failures and skips

- The existing combo suite asserted a configured price of 7 while the disposable API returned 12. Its card-image fixture expected height 480 while the endpoint returned 600. Guest and registered cart protection, mixed COD checkout, atomic inventory and protected card checkout passed. No backend catalogue, pricing or image code was edited by this SEO task. Reconcile these two baseline mismatches before signing off the release.
- The default Node suite skips tests requiring Chromium/build fixtures, an Apache/PHP HTTPS fixture, or a staging-only SDK build. Three new tests are opt-in, covering the private utility Apache path, the PHP catalogue gateway and the responsive Home comparison. All three were run separately, along with the pre-existing information browser suite. The remaining browser/serving suites and staging SDK checks require compatible fixtures and were not rerun against the candidate.
- The Python errors are strict guards. The starting local rewrite file already disagreed with the reviewed Apache checksum and the pre-existing variant gateway already disagreed with the pinned variant digest. The corresponding tests failed with the same errors against archived baseline rules. No guard was relaxed.
- The public audit's 447 production sitemap URLs are independent evidence. The candidate fixture verifies generated behavior with one product and one variant. It cannot establish production catalogue completeness, campaign expiry timing or account-dependent Google eligibility. No real payment, tracking event, deployment or production database operation ran.

## Phase 2 results and opt-in tests

The baseline above is historical. The default Customer run remains 241 passed, 0 failed, 20 skipped. Targeted Chrome/PHP passed 6, hosting/inventory passed 42, publication recovery passed 9, gateway lifecycle passed 12 and settlement/CAPI outbox passed 50. The full combo suite with Chromium passed 12, zero failed and zero skipped. Apache/PHP verified current Offers, combo responses, both collection gateways, protected files, canonical normalization, valid variant response and rejection of ambiguous variants. The strict refresh validated 714 product offers on the synthetic full-size fixture. Failed API generation retained the last good homepage and the separate publisher lock rejected a concurrent writer.

| Default skip name | Required fixture | Separate Phase 2 coverage | Production significance |
|---|---|---|---|
| account routes at six widths and customer workflows | Compiled account fixture and Chrome | Pending equivalent fixture | Auth/account |
| late promotion data keeps the benefits strip in place at mobile and desktop widths | Chrome, compiled Home fixture | Active campaign measured, existing late-promotion test pending | Layout stability |
| information pages work before JavaScript, on refresh and through footer navigation | Chrome and fixture SSR output | Passed | Public navigation and metadata |
| landing hydration, numbered navigation, history, filtering and temporary failure | Chrome and landing route fixture | Apache routing and performance samples ran. Full interaction case pending | Collection discovery |
| My Reviews loads both linked photos and omits the gallery for a text-only review | Account/reviews fixture and Chrome | Pending | Customer account |
| product cards reuse primary gallery variants and preserve original-only slides | Chrome and image fixture | Pending | Catalogue imagery |
| built product heads match hydration, related-product navigation and refresh | Chrome and product metadata fixture | Product HTTP and full static validation ran | Product indexing |
| new and renamed products resolve by UUID on navigation and refresh | Chrome and product lifecycle fixture | PHP canonical and guard checks ran | Product URL lifecycle |
| storefront HTTP status, canonical HTML and normalization across hosts | Two loopback listeners and populated resolver | Related Apache cases ran. Full dual-host fixture pending | Routing |
| Shop page aliases, missing pages and filter responses have explicit server behaviour | Loopback Apache and multiple snapshots | Filtered Shop checked. Existing full matrix pending | Crawl controls |
| tracking-only Shop requests retain the landing page and clean canonical | Loopback Apache populated multi-page catalogue | Existing full matrix pending | URL indexing |
| taxonomy gateway preserves tracking and returns authoritative statuses | Loopback PHP catalogue fixture | Both collection gateways checked | Collection indexing |
| private storefront entry points are non-indexable before JavaScript runs | Loopback Apache/PHP, fixture SSR | Passed separately. Added in Phase 1 | Private indexing policy |
| Shop discovery and navigation before and after JavaScript on desktop and mobile | Chrome and populated Shop fixture | Static 306-product crawl passed, full browser interaction pending | Navigation |
| compiled staging checkout follows backend capability and ignores forged return status | Isolated staging SDK-enabled frontend and mock payment provider | Socket-only payment regression ran. Staging UI case pending | Payment integrity |
| compiled result page starts only the authorized replacement for each checkout principal | Same isolated staging SDK fixture | Socket-only payment regression ran. Staging UI case pending | Payment integrity |
| PHP Offers and combo gateway use only authoritative current catalogue data | PHP CGI, isolated loopback catalogue | Passed separately. Added in Phase 1 | Price and availability freshness |
| homepage content and public navigation survive Vue mount at six viewport widths | Chrome and populated fixture build | Passed separately. Added in Phase 1 | Crawlability |
| built product selects connector, resets quantity and sends its SKU on all purchase paths | Chrome and matching variant commerce fixture | Variant fixture and pre-existing payment tests ran, full browser case pending | SKU attribution to cart and checkout |
| guest checkout review shows both authoritative COD lines and hides unavailable providers | Chrome and quotation fixture | Relevant mixed checkout DB coverage ran | Checkout integrity |
