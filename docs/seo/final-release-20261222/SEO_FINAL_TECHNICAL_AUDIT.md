# Technical audit

| Area | Local evidence | Remaining live evidence |
|---|---|---|
| Homepage | Initial HTML, one H1, crawlable and escaped discovery links, fixture-generated data | Current highlights, scheduled refresh, metadata and theme on live |
| Shop and collections | Canonical, pagination and listing guards, fixture category/brand pages and sitemaps | Complete production membership, filters and missing responses on LiteSpeed |
| Products and variants | Fixture Product, BreadcrumbList, canonical and variant noindex checks | Independent production prices, availability, discounts and ProductGroup coverage |
| Offers | PHP fixture tests cover changed prices, query filters, empty catalogue and 503 fallback | Current production campaign and resolver latency |
| Combos | Featured query regression, PHP fixture and noindex directive alignment | Integrated LiteSpeed valid/missing routes plus purchasing smoke checks |
| Utility | Static utility shell and hosting guard tests | Real initial HTML headers and exact raw redirect query under LiteSpeed |

Local results do not establish site-wide production crawl completeness. Merchant Center, external Meta catalogue and image behavior, crawler firewall investigation, and CDN are excluded. See [structured data](SEO_FINAL_STRUCTURED_DATA_REPORT.md), [sitemap](SEO_FINAL_SITEMAP_VALIDATION.md) and [rehearsal](SEO_FINAL_LITESPEED_REHEARSAL.md).
