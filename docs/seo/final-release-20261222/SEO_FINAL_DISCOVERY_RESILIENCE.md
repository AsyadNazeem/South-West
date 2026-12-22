# Customer discovery resilience review

Baseline 7d91b20d681e281f891fbf135cc2a965e8b9ea42. This is a local review candidate. The branch and deployed site have not changed.

## Failure and correction

Vue mounted over verified landing HTML, ignored its saved state, and treated all browser catalogue failures as an indexing decision. Shop, Offers and directories similarly replaced their initial links with empty or error views. A secondary variant lookup 404 could invalidate a confirmed parent product.

Version 1 is a DOM projection of the verified server or build document. A direct child of #app supplies data-discovery-version="1" and the exact data-discovery-path. The path must match the document route and its single canonical. A recognized robots directive, heading and description are required. The projection reads the initial link labels, safe site-relative catalogue routes, navigation groups, and prev/next/current states as text. Collection JSON-LD must identify the same canonical. The existing southwest-landing-state tuple remains intact for the PHP live snapshot comparison and publication inventory. The same marker is present in the PHP-generated landing and populated Offers branches.

Only canonical paths and campaign-query aliases may use this fallback. Filtered URLs retain the noindex policy and never receive an unfiltered listing as their filter results. Matching live results replace the fallback after validation; a small in-memory route-keyed cache supports Back/Forward. Failed requests keep the matching discovery content. HTTP 404 or 410 with the public collection API's exact absence envelope can invalidate it. HTML errors and generic failures cannot. A proxy that forges an identical JSON absence envelope cannot be distinguished client-side with the deployed API contract.

The fallback renders links and a retry message. It contains no prices, stock claims, HTML injection, forms, quick-add controls or purchase events. Product fallback hides payment prices and disables Buy Now and Add to Cart. Existing static product and variant SEO policies remain in place. The browser behavior does not vary by user agent. The PHP upstream verification path still returns 503 with Retry-After on its own outage. A first visit without trusted route content still depends on live data.

## Reproducible local release gate

From an isolated Customer checkout with locked dependencies already installed, generate a fresh fixture dist. Never publish this output. The network preload serves 23 synthetic parents, including eight Lightning Cables entries and a numbered brand collection. The test harness uses local PHP CGI and Chromium with intercepted requests.

~~~sh
export VITE_API_URL=https://fixture.invalid/api VITE_MEDIA_URL=https://fixture.invalid
export VITE_META_PIXEL_ENABLED=false VITE_GTM_CONTAINER_ID=
NODE_OPTIONS="--require=$PWD/tests/fixtures/discovery-build.cjs" \
  SW_SEO_STRICT_REFRESH=1 SW_SEO_VARIANT_SNAPSHOTS=1 npm run build
: "${CHROME_BIN:?Set the local Chromium or Chrome executable}"
: "${SEO_TEST_PHP_CGI:?Set the local php-cgi executable}"
SEO_RESILIENCE_DIST="$PWD/dist" npm run test:seo-release
~~~

This release command fails if fixture output, Chromium or PHP CGI is missing. The default Customer suite may skip opt-in cases; its skip count does not replace the required browser gate. Run the default Customer suite, existing landing and Shop browser regressions, PHP lint, hosting/inventory/transaction tests, and scheduled publication and recovery tests as well.

The previous isolated Chromium reproduction served eight Lightning Cables links with HTTP 200 and index, follow, then the mounted DOM lost all eight, its canonical and its schema on every tested temporary failure. The updated release gate compares the initial and mounted SEO signals, including parsed PHP JSON-LD. Its PHP check isolates dynamic rendering by changing fixture entity data so the server cannot reuse the static snapshot.

## Deployment and rollback

After approval and commit, build a fresh Customer payload with the pinned production build settings and real approved catalogue. The frontend bundle, versioned markup and two PHP gateways form one release. Do not reuse the older seal or hand-copy a gateway or index.html. Use the existing guarded inventory, prepare, seal and activate procedure with new before-images, and the existing rollback command with that same job. The gateway transitions are checksum-pinned in customer_release.py. Live .htaccess, product-route.php, locks, scheduled job definitions, Backend, payments and tracking integrations are outside this change.

Operator gate before activation: verify candidate checksums, preserve live inventory and backup evidence, run the release matrix, and approve the Customer-only activation. After deployment, compare raw and fully rendered Lightning Cables HTML and repeat Search Console live inspection. Local tests cannot establish that Google's production API requests will succeed.

## Local validation completed

- Required Chromium release gate: 11 passed, zero failures or skips. The matrix exercised static and separately PHP-generated Lightning Cables, all temporary failures including real browser timeout and CORS, typed absence, filtered and empty responses, PHP 503, Back navigation, a stale request, snapshot path/link validation, populated Offers, directories, Shop, product and variant controls.
- Existing independent landing and Shop browser checks: 2 passed, zero failures or skips.
- Python hosting, inventory and transactions: 58 passed. Scheduled publication and recovery: 9 passed.
- Production-mode fixture build: 23 parent snapshots, 23 variant snapshots, 38 sitemap URLs and two Shop pages. Shop discovery found all 23 items with no duplicates or broken links. PHP gateway lint passed. This fixture is not a production catalogue.
- Disposable exact-gateway preparation, activation and rollback passed. The original gateway before-images were verified and restored. No production access or file updates were involved.
- Full default Customer command with PHP CGI: 246 passed, zero failed, 20 opt-in tests skipped; the mandatory matrix and the relevant legacy browser checks were run separately. Product selection and mocked guest checkout passed (2 checks). The homepage/SEO and seven information-route control suite passed serially (7 checks), after a parallel run had a fixture-theme error and homepage timeout.

## Final manual verification

The subsequent manual review corrected two Shop defects:
- Inconsistent numbered pagination responses.
- Tracking-only query changes interrupting active requests.

Final local results:
- Default JavaScript suite: 245 passed, 0 failed, 21 skipped.
- Required Chromium resilience suite: 15 passed, 0 failed.
- Python deployment safety: 58 passed, 0 failed.
- Python publication and recovery: 125 passed, 0 failed.
- Shop discovery: 23 of 23 fixture products, 100% coverage.
- Both exact gateway transitions accepted.
- Both unknown gateway versions rejected.
- Local activation and rollback completed.
- All 309 original file hashes and modes restored.
- Backend repository diff empty.
- Customer and Backend payment method parity passed.
- Git diff validation passed.

The variant publication test fixtures were aligned with the
existing migration approval requirements. Production publication
logic was not modified.

Production deployment, live crawler accessibility, payment
reconciliation cron execution and mixed-version browser
compatibility remain subject to verification.

## Final targeted browser regression

- All 23 targeted browser tests passed across the final runs.
- No outstanding failures or skipped targeted tests.
- The legacy Shop browser mock was corrected to match the
  existing Backend numbered and cursor pagination contract.
- No additional application code changes were required.
- Combined passing test results: 451.
