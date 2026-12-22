# Regression test report

| Check | Result |
|---|---|
| Customer default suite | 244 passed, 0 failed, 20 skipped |
| Targeted Chromium and PHP Customer suite | 6 passed, 0 failed, 0 skipped |
| Local Apache/PHP routing | Passed, including utility noindex, payment-result path and slash, filtered Offers, combo handling, both collection gateways and product/variant cases |
| Backend mocked Meta catalogue, CAPI, combo checkout and cart availability | 171 passed, 0 failed, 0 skipped |
| Disposable MySQL gateway lifecycle | 12 passed, 0 failed, 0 skipped |
| Disposable MySQL settlement and CAPI outbox | 50 passed, 0 failed, 0 skipped |
| Disposable MySQL combo with Chromium | 12 passed, 0 failed, 0 skipped |
| Admin suite | 39 passed, 0 failed, 4 skipped |
| Hosting and publication recovery | 42 passed and 9 passed |
| Customer production-mode synthetic fixture build | Passed, 447 sitemap URLs, 306 parents, 408 explicit variants, 16 Shop pages |
| Admin production-mode fixture build | Passed |
| Strict SEO refresh | Passed on the disposable document root, including validation of 714 offers and transaction publication |
| JavaScript syntax, Python parsing, PHP lint, Git whitespace | Passed |

The default browser skips require isolated build fixtures, browser or PHP/Apache settings. The 6 targeted tests use controlled routing and SSR output. The Admin suite retains four browser cases that require the Admin browser fixture. Its fixture build was exercised without deploying it.

A restricted run blocked loopback catalogue tests. The isolated loopback rerun passed after updating an old CAPI test with the production implementation's required fixture-only event ID configuration. The disposable outbox regression also uses the actual restricted matching mode with mock transport and tests duplicate enqueue ID preservation. No production CAPI source change was made.

Commands included Customer `npm test`, repository Admin tests from `Frontend/Admin/src`, focused Backend node:test on `metaCatalog*.test.js`, `metaPurchase.test.js`, combo checkout and cart availability, and Customer Python tools and publication suites. Temporary copies of the existing database harnesses admitted the requested integration branch and still enforced their normal isolated socket, networking, and database identity checks. Local logs are `/tmp/sw-reconcile-*.log`. Production, payment providers and Meta transmission were outside these tests.
