# Integrated regression results

The reported successful runs used local Node 22.21.1, Python 3.12.3 and PHP CGI/CLI 8.3.7. Native dependencies were taken from a previously working local install after fresh registry installation timed out and an offline Customer install missed vue-router. The lockfiles were preserved. Backend locked installation and its suite also passed. Fresh locked Customer installation remains required on the release host.

| Suite | Command from component root | Pass | Fail | Skip |
|---|---|---:|---:|---:|
| Customer | SEO_TEST_PHP_CGI=/opt/homebrew/bin/php-cgi npm test | 245 | 0 | 19 |
| Backend | NODE_ENV=test node --test src/tests/metaCatalog*.test.js src/tests/metaPurchase.test.js src/tests/comboCheckout.test.js src/tests/comboCartAvailability.test.js src/tests/gatewayReturnVerification.test.js src/tests/gatewaySettlementConflict.test.js | 219 | 0 | 0 |
| Hosting and inventory | python3 -m unittest discover -s tools/tests | 42 | 0 | 0 |
| Publication/recovery | python3 -m unittest discover -s tests -p '*publication_test.py' | 9 | 0 | 0 |
| Catalogue installer | python3 Backend/scripts/test-meta-catalog-release-transaction.py -v from repo root | 4 | 0 | 0 |
| Gateway lifecycle | node --test --test-concurrency=1 src/tests/gatewayLifecycle.mysql.test.js | 12 | 0 | 0 |
| Settlement and CAPI | node --test --test-concurrency=1 src/tests/gatewayMetaPurchase.mysql.test.js src/tests/gatewaySettlement.mysql.test.js | 50 | 0 | 0 |
| Combo catalogue with Chromium and loopback storefront | COMBO_CUSTOMER_DIST=fixture/dist node --test --test-concurrency=1 src/tests/comboOfferCatalogue.mysql.test.js | 12 | 0 | 0 |
| SEO browser and PHP subset | With CHROME_BIN, SEO_TEST_CUSTOMER_DIST and SEO_TEST_PHP_CGI set, node --test tests/storefrontSeoCompletion.test.mjs | 4 | 0 | 0 |

MySQL suites used freshly initialized socket-only databases. Customer skips are opt-in serving, browser and built-app cases. The targeted SEO browser rerun exercised all six viewport widths. The first combo browser attempt used a fixture-invalid API origin and failed; the fresh loopback API build passed all 12 tests. Admin rerun is outside the changed scope. An initial Backend attempt with an incomplete native module installation failed to load sharp in seven test files. The isolated source rerun with working installed dependencies passed. No genuine payments, mail, or analytics events were initiated.

## Controlled-live preparation update

- Latest Customer rerun after the strict homepage regression: 246 passed, zero failed and 19 opt-in cases skipped.
- Latest Python hosting, inventory and transaction rerun: 47 passed, zero failed or skipped.
- Scheduled-publication and recovery regression: 9 passed, zero failed or skipped.
- Production-catalogue artifact after strict homepage finalization: 306 product pages and 123 immutable bundles passed the full selective build inventory.
- Prepared, sealed, activated and rolled back that artifact on a disposable document root through both publication locks. Restored the routing bytes and source pointer and preserved reused assets and protected feeds. This validates filesystem transactions with synthetic cPanel directives, not live LiteSpeed behavior.

## Exact cPanel merger correction

- 49 Python hosting, deployment inventory, activation and rollback tests passed. The fixture matches the supplied live SHA-256 and reproduces the previous rejection.
- 9 scheduled publication and recovery regression tests passed.
- Local Apache/PHP checks against the exact merged rules passed for both payment paths, the raw encoded www redirect, valid/missing/invalid combo paths with a single indexing header, internal inventory denial and the separate media host. LiteSpeed execution remains part of approved controlled live verification.

## Variant slug migration correction

- Customer full suite with local PHP CGI: 246 passed, zero failed, 19 opt-in cases skipped.
- Hosting, migration and deployment transaction: 58 passed, zero failed or skipped.
- Scheduled publication and recovery: nine passed, zero failed or skipped.
- Disposable publish/rollback used the reported slug pair with a previously captured catalogue reshaped locally to represent the move. The corrected tools rejected missing approval, recorded and retired the old path, restored its bytes and mode, and published it through the independent scheduled transaction.
