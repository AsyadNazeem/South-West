> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# Production deployment preparation

Customer-only. Keep all existing production variables, PAYable configuration and analytics/pixel settings. Preserve the live CAPI configuration. Phase 3 confirmed that production CAPI is enabled. Use the existing Customer build configuration, including the deployed variant snapshot mode where enabled. No new production environment variables or migrations are required. `SW_PRODUCT_RESOLVER_LOOPBACK_PORT` is a local test override and should be absent from production.

## Preconditions

1. Identify the exact deployed revision and limits of the Customer document root with the hosting operator. Compare its live rules including the cPanel handler, cPanel error directives and verified combo noindex directives. Reconcile the inventory in the implementation report selectively.
2. Verify actual live Apache and PHP gateway bytes against the approved transitions in the checksum audit. Retain existing checks in `tools/hosting_config.py` and `tools/customer_release.py`.
3. Confirm PHP 8.4 availability, HTTPS access from PHP to the public catalogue API, and LiteSpeed rewrite/header behavior with a separate staging rehearsal. Validate timeout, PHP process concurrency and Offers response time against representative load.
4. Produce independently reviewed canonical catalogue and landing inventories where removals are involved. Verify the active cron points to the same SEO source revision as the new shell. Coordinate the existing publisher and deployment locks before activation.

## Build and preflight

Run from `Frontend/Customer` in the approved source revision. Start with fresh build output and use an approved catalogue source.

```sh
npm ci
npm test
npm run build
python3 scripts/shop_crawl.py dist
python3 -m unittest discover -s tools/tests
python3 -m unittest discover -s tests -p '*publication_test.py'
php -l public/storefront-seo-route.php
php -l public/landing-route.php
```

The package build performs the Vite production build, Customer information SSR, sitemap/product/variant/collection generation and homepage HTML generation. Compare output with an independent public catalogue export. Every sitemap URL should return HTTP 200 with an absolute self-canonical, indexable initial HTML and no noindex header. Crawl internal links and compare product JSON-LD and variant price/availability to authoritative data. Verify protected or filtered URLs are absent.

## Prepare and rehearse under approval

Use the configured Customer document root and existing private, approved release directory. The helper performs no live activation.

```sh
python3 tools/customer_release.py inventory dist "$CUSTOMER_DOCUMENT_ROOT"
python3 tools/customer_release.py prepare dist "$CUSTOMER_DOCUMENT_ROOT" "$PRIVATE_RELEASE_JOB"
python3 tools/customer_release.py restore-preview "$PRIVATE_RELEASE_JOB" "$PRIVATE_RESTORE_DIRECTORY"
```

Pass `--reviewed-catalog` and `--reviewed-landings` when required, with the independently reviewed inventories. Verify generated manifests, prior files, merged directives and rollback completeness in private storage. Use the existing hosting operator activation procedure under the same locks. Stage hashed assets, the utility shell and PHP gateway before activating the merged routing rules. Keep prior assets through rollback verification. Never overlay Admin, media or Backend roots. The repository cPanel Git hook remains non-publishing.

## Smoke checks

- Verify apex HTTPS normalization, Shop pagination, valid and invalid product and combo routes, filtered and tracking-only Offers, brand and category pages and the complete sitemap.
- Use public or fixture values for raw GET/header checks. Verify cart, checkout, auth and payment-result entry points return noindex and preserve opaque query strings in redirects. Keep account data authenticated.
- Verify Offers links, visible prices, availability and expiry against the current authoritative response and measure gateway and route timings.
- Verify representative mobile and desktop pages with an active theme and without one. Repeat several fresh-cache runs. Check web vitals in the authorized Search Console account after sufficient field data is collected.
- Under the existing lock configuration, rehearse `bash scripts/refresh-product-seo.sh --dry-run` with the deployed settings and the same source hash. Check generated catalogue, counts and logs, then resume only the existing approved coordinated schedule. Keep standalone sitemap publication disabled.

See [existing SEO publication operations](../../Frontend/Customer/tools/PRODUCT_SEO_OPERATIONS.md).

## Phase 2 release order and operator gates

Confirm the live hashes first using the [read-only LiteSpeed procedure](SEO_LITESPEED_REHEARSAL.md). Rehearse the exact candidate and recovery manifests on a separate vhost. Coordinate the Backend featured-query change first, then the Customer build and publisher source on the same approved revisions. This Phase 2 change requires no database migration or Admin publication. Keep the scheduled process paused under the existing process and publication locks during the approved transition. The repository has no enabled cPanel production activation command. The operator must use the established reviewed hosting activation and backup workflow after the rehearsal.
